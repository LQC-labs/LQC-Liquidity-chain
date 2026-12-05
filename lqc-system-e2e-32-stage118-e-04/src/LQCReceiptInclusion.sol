// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @dev Verifies an inclusion proof against the receipts root in a canonical EVM block header.
library LQCReceiptInclusion {
    error InvalidProof();

    struct Item { uint256 start; uint256 end; bool list; }

    function _item(bytes memory raw, uint256 p, uint256 limit) internal pure returns (Item memory a, uint256 next) {
        if (p >= limit) revert InvalidProof();
        uint256 prefix = uint8(raw[p++]);
        if (prefix < 128) return (Item(p - 1,p,false),p);
        a.list = prefix >= 192;
        uint256 base = a.list ? 192 : 128;
        uint256 length = prefix - base;
        if (length > 55) {
            uint256 n = length - 55;
            if (p + n > limit || raw[p] == 0) revert InvalidProof();
            length = 0;
            for (uint256 i; i < n; ++i) length = (length << 8) | uint8(raw[p++]);
            if (length < 56) revert InvalidProof();
        }
        next = p + length;
        if (next > limit || (!a.list && length == 1 && uint8(raw[p]) < 128)) revert InvalidProof();
        a = Item(p,next,a.list);
    }

    function _root(bytes memory raw, uint256 offset) internal pure returns (Item memory a) {
        uint256 end;
        (a,end) = _item(raw,offset,raw.length);
        if (!a.list || end != raw.length) revert InvalidProof();
    }

    function _field(bytes memory raw, Item memory list, uint256 index)
        internal pure returns (Item memory a, uint256 encodedStart, uint256 encodedEnd)
    {
        if (!list.list) revert InvalidProof();
        encodedEnd = list.start;
        for (uint256 i; i <= index; ++i) {
            encodedStart = encodedEnd;
            (a,encodedEnd) = _item(raw,encodedStart,list.end);
        }
    }

    function _word(bytes memory raw, Item memory a, uint256 width) internal pure returns (bytes32 out) {
        if (a.list || a.end - a.start != width || width > 32) revert InvalidProof();
        uint256 p = a.start;
        assembly ("memory-safe") { out := mload(add(add(raw,32),p)) }
        if (width < 32) out = bytes32(uint256(out) >> (8 * (32 - width)));
    }

    function _hash(bytes memory raw, uint256 start, uint256 end) internal pure returns (bytes32 out) {
        assembly ("memory-safe") { out := keccak256(add(add(raw,32),start),sub(end,start)) }
    }

    function _key(uint256 index) internal pure returns (bytes memory key) {
        if (index < 128) return abi.encodePacked(index == 0 ? bytes1(0x80) : bytes1(uint8(index)));
        uint256 length;
        for (uint256 n=index; n != 0; n >>= 8) ++length;
        key = new bytes(length+1);
        key[0] = bytes1(uint8(128+length));
        for (uint256 i=length; i != 0; --i) { key[i]=bytes1(uint8(index)); index >>= 8; }
    }

    function _nibble(bytes memory raw, uint256 offset) internal pure returns (uint256) {
        uint256 b = uint8(raw[offset/2]);
        return offset%2 == 0 ? b >> 4 : b & 15;
    }

    function _next(bytes memory node, Item memory child, uint256 start, uint256 end)
        internal pure returns (bytes32 hash, uint256 inlineLength)
    {
        if (!child.list) return (_word(node,child,32),0);
        inlineLength = end - start;
        if (inlineLength >= 32) revert InvalidProof();
        hash = _hash(node,start,end);
    }

    function receiptHash(bytes calldata header, bytes32 blockHash, uint256 txIndex, bytes[] calldata nodes)
        internal pure returns (bytes32) {
        return includedHash(header,blockHash,txIndex,nodes,5);
    }

    function includedHash(bytes calldata header, bytes32 blockHash, uint256 txIndex, bytes[] calldata nodes,
        uint256 rootIndex) internal pure returns (bytes32)
    {
        if (keccak256(header) != blockHash || nodes.length == 0 || nodes.length > 64) revert InvalidProof();
        bytes memory h = header;
        (Item memory root,,) = _field(h,_root(h,0),rootIndex);
        bytes32 expected = _word(h,root,32);
        bytes memory key = _key(txIndex);
        uint256 pos;
        uint256 embedded;
        for (uint256 i; i < nodes.length; ++i) {
            bytes memory node = nodes[i];
            if (keccak256(node) != expected || (embedded != 0 && node.length != embedded) ||
                (i != 0 && embedded == 0 && node.length < 32)) revert InvalidProof();
            Item memory list = _root(node,0);
            (Item memory head,,uint256 second) = _field(node,list,0);
            (,uint256 valueStart,uint256 valueEnd) = _field(node,list,1);
            Item memory child;
            uint256 start;
            uint256 end;
            if (valueEnd == list.end) {
                if (head.list || head.start == head.end) revert InvalidProof();
                uint256 offset = 2*head.start;
                uint256 flag = _nibble(node,offset);
                if (flag > 3 || (flag%2 == 0 && _nibble(node,offset+1) != 0)) revert InvalidProof();
                uint256 begin = offset + 2 - flag%2;
                for (uint256 j=begin; j<2*head.end; ++j) {
                    if (pos>=2*key.length || _nibble(key,pos++)!=_nibble(node,j)) revert InvalidProof();
                }
                (child,) = _item(node,second,list.end);
                if (flag >= 2) {
                    if (pos != 2*key.length || child.list || i+1 != nodes.length) revert InvalidProof();
                    return _hash(node,child.start,child.end);
                }
                start=valueStart; end=valueEnd;
            } else {
                (Item memory branchValue,,uint256 branchEnd)=_field(node,list,16);
                if (branchEnd != list.end) revert InvalidProof();
                if (pos == 2*key.length) {
                    if (branchValue.list || i+1 != nodes.length) revert InvalidProof();
                    return _hash(node,branchValue.start,branchValue.end);
                }
                (child,start,end) = _field(node,list,_nibble(key,pos++));
            }
            (expected,embedded) = _next(node,child,start,end);
        }
        revert InvalidProof();
    }

    function verifyLogs(bytes memory raw, uint256 settlementLog, uint256 receiptLog, bytes32 expectedSettlement, bytes32 expectedReceipt)
        internal pure
    {
        if (raw.length == 0) revert InvalidProof();
        uint256 offset = uint8(raw[0]) < 128 ? 1 : 0;
        if (offset == 1 && raw[0] == 0) revert InvalidProof();
        Item memory list = _root(raw,offset);
        (Item memory status,,) = _field(raw,list,0);
        (Item memory logs,,uint256 end) = _field(raw,list,3);
        if (_word(raw,status,1) != bytes32(uint256(1)) || end != list.end) revert InvalidProof();
        if (_log(raw,logs,settlementLog) != expectedSettlement || _log(raw,logs,receiptLog) != expectedReceipt) revert InvalidProof();
    }

    function _log(bytes memory raw, Item memory logs, uint256 index) internal pure returns (bytes32) {
        (Item memory log,,) = _field(raw,logs,index);
        (Item memory emitter,,) = _field(raw,log,0);
        (Item memory topics,,) = _field(raw,log,1);
        (Item memory data,,uint256 end) = _field(raw,log,2);
        if (end != log.end || data.list) revert InvalidProof();
        bytes32[4] memory t;
        for (uint256 i; i<4; ++i) {
            (Item memory topic,,uint256 tail) = _field(raw,topics,i);
            t[i] = _word(raw,topic,32);
            if (i==3 && tail!=topics.end) revert InvalidProof();
        }
        return keccak256(abi.encode(address(uint160(uint256(_word(raw,emitter,20)))),t,_hash(raw,data.start,data.end)));
    }
}
