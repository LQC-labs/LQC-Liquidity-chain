// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Shake} from "./Shake.sol";

/// @notice FIPS 204 ML-DSA-65 pure verification. This contract accepts no private keys.
contract MlDsa65 {
    uint256 private constant Q = 8380417;
    uint256 private constant ROOT = 1753;
    uint256 private constant INV_256 = 8347681;
    uint256 private constant GAMMA1 = 524288;
    uint256 private constant GAMMA2 = 261888;
    uint256 private constant BETA = 196;
    uint256 private constant HINTS = 55;
    uint256 private constant Z_OFFSET = 48;
    uint256 private constant H_OFFSET = 3248;

    function verify(bytes calldata pk, bytes calldata message, bytes calldata signature) external pure returns (bool) {
        return verifyWithContext(pk, message, signature, "");
    }

    function verifyWithContext(bytes calldata pk, bytes calldata message, bytes calldata signature, bytes memory context)
        public pure returns (bool)
    {
        if (pk.length != 1952 || signature.length != 3309 || context.length > 255) return false;
        bool[256][6] memory hints;
        if (!decodeHints(signature, hints)) return false;

        uint256[256] memory roots = twiddles();
        uint256[256][5] memory response;
        for (uint256 col; col < 5; ++col) {
            for (uint256 i; i < 256; ++i) {
                uint256 v = unpack(signature, Z_OFFSET+640*col, i, 20);
                // |gamma1 - v| < gamma1 - beta, with both boundaries rejected.
                if (v <= BETA || v >= 2*GAMMA1-BETA) return false;
                response[col][i] = Q+GAMMA1-v;
                if (response[col][i] >= Q) response[col][i] -= Q;
            }
            transform(response[col], roots);
        }

        bytes memory commitment = signature[:48];
        uint256[256] memory challenge = challengePoly(commitment);
        transform(challenge, roots);
        bytes memory mu = Shake.hash(
            bytes.concat(Shake.hash(pk,64), bytes1(0), bytes1(uint8(context.length)), context, message),64
        );
        bytes memory packed = new bytes(768);
        for (uint256 row; row < 6; ++row) {
            packRow(pk, row, response, challenge, roots, hints[row], packed);
        }
        bytes memory recomputed=Shake.hash(bytes.concat(mu, packed),48);
        for (uint256 i; i<48; ++i) if (recomputed[i]!=commitment[i]) return false;
        return true;
    }

    function unpack(bytes calldata input, uint256 offset, uint256 index, uint256 width)
        private pure returns (uint256 value)
    {
        uint256 bit = index*width;
        assembly ("memory-safe") {
            let p := add(input.offset, add(offset, shr(3,bit)))
            let word := calldataload(p)
            let littleEndian := or(or(byte(0,word), shl(8,byte(1,word))),shl(16,byte(2,word)))
            value := and(shr(and(bit,7),littleEndian),sub(shl(width,1),1))
        }
    }

    function decodeHints(bytes calldata signature, bool[256][6] memory hints) private pure returns (bool) {
        uint256 start;
        for (uint256 row; row < 6; ++row) {
            uint256 end = uint8(signature[H_OFFSET+HINTS+row]);
            if (end < start || end > HINTS) return false;
            for (uint256 j = start; j < end; ++j) {
                uint8 index = uint8(signature[H_OFFSET+j]);
                if (j > start && index <= uint8(signature[H_OFFSET+j-1])) return false;
                hints[row][index] = true;
            }
            start = end;
        }
        for (uint256 j = start; j < HINTS; ++j) if (signature[H_OFFSET+j] != 0) return false;
        return true;
    }

    function twiddles() private pure returns (uint256[256] memory roots) {
        uint256 power = 1;
        for (uint256 i; i < 256; ++i) {
            uint256 reverse;
            for (uint256 j; j < 8; ++j) reverse = (reverse<<1)|((i>>j)&1);
            roots[reverse] = power;
            power = mulmod(power, ROOT, Q);
        }
    }

    function transform(uint256[256] memory a,uint256[256] memory roots) private pure {
        uint256 k;
        unchecked {
            for (uint256 length=128; length > 0; length >>= 1) {
                for (uint256 start; start < 256; start += 2*length) {
                    uint256 root = roots[++k];
                    assembly ("memory-safe") {
                        for { let j:=start } lt(j,add(start,length)) { j:=add(j,1) } {
                            let left:=add(a,mul(j,32))
                            let right:=add(a,mul(add(j,length),32))
                            let t:=mulmod(root,mload(right),8380417)
                            let x:=mload(left)
                            mstore(right,addmod(x,sub(8380417,t),8380417))
                            mstore(left,addmod(x,t,8380417))
                        }
                    }
                }
            }
        }
    }

    function inverse(uint256[256] memory a,uint256[256] memory roots) private pure {
        uint256 k=256;
        unchecked {
            for (uint256 length=1; length<256; length<<=1) {
                for (uint256 start; start<256; start+=2*length) {
                    uint256 root=Q-roots[--k];
                    assembly ("memory-safe") {
                        for { let j:=start } lt(j,add(start,length)) { j:=add(j,1) } {
                            let left:=add(a,mul(j,32))
                            let right:=add(a,mul(add(j,length),32))
                            let x:=mload(left)
                            let y:=mload(right)
                            mstore(left,addmod(x,y,8380417))
                            mstore(right,mulmod(root,addmod(x,sub(8380417,y),8380417),8380417))
                        }
                    }
                }
            }
            for (uint256 i; i<256; ++i) a[i]=mulmod(a[i],INV_256,Q);
        }
    }

    function challengePoly(bytes memory seed) private pure returns (uint256[256] memory c) {
        Shake.Sponge memory s=Shake.init(seed,136);
        uint256 signs;
        for (uint256 i; i<8; ++i) signs |= uint256(Shake.next(s)) << (8*i);
        for (uint256 i=207; i<256; ++i) {
            uint256 j=Shake.next(s);
            while (j>i) j=Shake.next(s);
            c[i]=c[j];
            c[j]=(signs&1)==0?1:Q-1;
            signs>>=1;
        }
    }

    function packRow(
        bytes calldata pk,uint256 row,uint256[256][5] memory z,uint256[256] memory c,
        uint256[256] memory roots,bool[256] memory hints,bytes memory packed
    ) private pure {
        uint256[256] memory w;
        Shake.matrixFour(pk[:32],row,z,w);
        Shake.Sponge memory s=Shake.init(bytes.concat(pk[:32],bytes1(uint8(4)),bytes1(uint8(row))),168);
        Shake.matrixProduct(s,z[4],w);
        uint256[256] memory key;
        for (uint256 i; i<256; ++i) key[i]=unpack(pk,32+320*row,i,10)<<13;
        transform(key,roots);
        for (uint256 i; i<256; ++i) w[i]=addmod(w[i],Q-mulmod(c[i],key[i],Q),Q);
        inverse(w,roots);
        for (uint256 i; i<256; i+=2) {
            packed[row*128+i/2]=bytes1(uint8(useHint(w[i],hints[i]) | (useHint(w[i+1],hints[i+1])<<4)));
        }
    }

    function useHint(uint256 value,bool hint) private pure returns (uint256 high) {
        uint256 alpha=2*GAMMA2;
        high=(value+GAMMA2-1)/alpha;
        bool positive;
        if (high==16) {
            high=0;
        } else {
            positive=value>high*alpha;
        }
        if (hint) high=(high+(positive?1:15))&15;
    }
}
