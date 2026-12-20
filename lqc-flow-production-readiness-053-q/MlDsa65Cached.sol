// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {MlDsa65Core} from "./MlDsa65Core.sol";
import {Shake} from "./Shake.sol";

/// @dev Created only with data derived inside the verifier. STOP prevents execution
/// of any material as instructions. Payload is read using EXTCODECOPY.
contract MlDsa65KeyRow {
    constructor(bytes memory payload) {
        bytes memory runtime = bytes.concat(hex"00", payload);
        assembly ("memory-safe") { return(add(runtime, 32), mload(runtime)) }
    }
}

/// @notice FIPS 204 pure ML-DSA-65 with immutable public-key data.
contract MlDsa65Cached is MlDsa65Core {
    bytes32 public constant ALGORITHM = keccak256("FIPS 204 pure ML-DSA-65");
    bytes32 public constant CACHE_FORMAT = keccak256("LQC ML-DSA-65 row BE24 v1");
    uint256 private constant POLYNOMIAL_BYTES = 768;
    uint256 private constant ROW_BYTES = 6 * POLYNOMIAL_BYTES;
    uint256 private constant TRANSCRIPT_BYTES = 64;

    struct Row { address data; bytes32 runtimeHash; }
    mapping(bytes32 => Row[6]) private rows;

    error InvalidKeyRow();
    error RowAlreadyRegistered();
    event RowRegistered(bytes32 indexed keyId, uint8 indexed row, address pointer, bytes32 runtimeHash);

    function keyId(bytes32 keyHash) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), address(this).codehash, ALGORITHM, CACHE_FORMAT, keyHash));
    }

    function rowInfo(bytes32 keyHash, uint8 row) external view returns (Row memory) {
        return rows[keyId(keyHash)][row];
    }

    /// @notice Permissionless computation of a unique immutable row for this key.
    /// Callers supply a public key, with all coefficients computed here.
    function registerRow(bytes calldata pk, uint8 row) external {
        if (pk.length != 1952 || row >= 6) revert InvalidKeyRow();
        bytes32 id = keyId(keccak256(pk));
        if (rows[id][row].data != address(0)) revert RowAlreadyRegistered();
        bytes memory payload = new bytes(ROW_BYTES);

        for (uint256 col; col < 5; ++col) {
            Shake.Sponge memory sponge = Shake.init(bytes.concat(pk[:32], bytes1(uint8(col)), bytes1(row)), 168);
            uint256 index;
            while (index < 256) {
                uint256 coefficient = Shake.sample23(sponge);
                if (coefficient < Q) {
                    writeCoefficient(payload, col * POLYNOMIAL_BYTES + index * 3, coefficient);
                    ++index;
                }
            }
        }
        uint256[256] memory key;
        for (uint256 i; i < 256; ++i) {
            key[i] = unpack(pk, 32 + 320 * row, i, 10) << 13;
        }
        transform(key, twiddles());
        for (uint256 i; i < 256; ++i) {
            writeCoefficient(payload, 5 * POLYNOMIAL_BYTES + i * 3, key[i]);
        }
        if (row == 0) payload = bytes.concat(payload, Shake.hash(pk, TRANSCRIPT_BYTES));

        address pointer = address(new MlDsa65KeyRow(payload));
        bytes32 runtimeHash = pointer.codehash;
        rows[id][row] = Row(pointer, runtimeHash);
        emit RowRegistered(id, row, pointer, runtimeHash);
    }

    function writeCoefficient(bytes memory payload, uint256 offset, uint256 coefficient) private pure {
        assembly ("memory-safe") {
            let ptr := add(add(payload, 32), offset)
            mstore8(ptr, shr(16, coefficient))
            mstore8(add(ptr, 1), shr(8, coefficient))
            mstore8(add(ptr, 2), coefficient)
        }
    }

    function verify(bytes calldata pk, bytes calldata message, bytes calldata signature) external view returns (bool) {
        return verifyWithContext(pk, message, signature, "");
    }

    function verifyWithContext(bytes calldata pk, bytes calldata message, bytes calldata signature, bytes memory context)
        public view returns (bool)
    {
        if (pk.length != 1952 || signature.length != 3309 || context.length > 255) return false;
        bool[256][6] memory hints;
        if (!decodeHints(signature, hints)) return false;
        bytes32 id = keyId(keccak256(pk));
        address[6] memory pointers;
        for (uint8 row; row < 6; ++row) {
            Row storage entry = rows[id][row];
            address pointer = entry.data;
            uint256 length = 1 + ROW_BYTES + (row == 0 ? TRANSCRIPT_BYTES : 0);
            if (pointer.code.length != length || pointer.codehash != entry.runtimeHash) return false;
            pointers[row] = pointer;
        }

        uint256[256] memory roots = twiddles();
        uint256[256][5] memory response;
        for (uint256 col; col < 5; ++col) {
            if (!decodeResponse(signature, col, response[col])) return false;
            transform(response[col], roots);
        }
        bytes memory commitment = signature[:48];
        uint256[256] memory challenge = challengePoly(commitment);
        transform(challenge, roots);
        bytes memory transcriptKey = new bytes(TRANSCRIPT_BYTES);
        address firstRow = pointers[0];
        uint256 rowBytes = ROW_BYTES;
        assembly ("memory-safe") {
            extcodecopy(firstRow, add(transcriptKey, 32), add(rowBytes, 1), TRANSCRIPT_BYTES)
        }
        bytes memory mu = Shake.hash(
            bytes.concat(transcriptKey, bytes1(0), bytes1(uint8(context.length)), context, message), 64
        );

        bytes memory packed = new bytes(768);
        // Padding makes the final three-byte coefficient safe to read as a word.
        bytes memory coefficients = new bytes(ROW_BYTES + 32);
        for (uint256 row; row < 6; ++row) {
            address pointer = pointers[row];
            assembly ("memory-safe") { extcodecopy(pointer, add(coefficients, 32), 1, rowBytes) }
            packCachedRow(coefficients, row, response, challenge, roots, hints[row], packed);
        }
        bytes memory recomputed = Shake.hash(bytes.concat(mu, packed), 48);
        bool accepted;
        assembly ("memory-safe") {
            let first := xor(mload(add(recomputed, 32)), mload(add(commitment, 32)))
            let last := shr(128, xor(mload(add(recomputed, 64)), mload(add(commitment, 64))))
            accepted := iszero(or(first, last))
        }
        return accepted;
    }

    function decodeResponse(bytes calldata signature, uint256 col, uint256[256] memory response)
        private pure returns (bool valid)
    {
        assembly ("memory-safe") {
            valid := 1
            let start := add(signature.offset, add(Z_OFFSET, mul(col, 640)))
            for { let i := 0 } lt(i, 256) { i := add(i, 1) } {
                let bit := mul(i, 20)
                let word := calldataload(add(start, shr(3, bit)))
                let little := or(or(byte(0, word), shl(8, byte(1, word))), shl(16, byte(2, word)))
                let value := and(shr(and(bit, 7), little), 0xfffff)
                if or(iszero(gt(value, BETA)), iszero(lt(value, sub(mul(2, GAMMA1), BETA)))) {
                    valid := 0
                    break
                }
                let coefficient := sub(add(Q, GAMMA1), value)
                if iszero(lt(coefficient, Q)) { coefficient := sub(coefficient, Q) }
                mstore(add(response, shl(5, i)), coefficient)
            }
        }
    }

    function packCachedRow(bytes memory coefficients, uint256 row, uint256[256][5] memory z, uint256[256] memory c,
        uint256[256] memory roots, bool[256] memory hints, bytes memory packed) private pure
    {
        uint256[256] memory accumulator;
        for (uint256 col; col < 6; ++col) {
            uint256[256] memory vector = col < 5 ? z[col] : c;
            bool subtract = col == 5;
            assembly ("memory-safe") {
                let source := add(add(coefficients, 32), mul(col, POLYNOMIAL_BYTES))
                for { let offset := 0 } lt(offset, 8192) { offset := add(offset, 32) } {
                    let product := mulmod(shr(232, mload(source)), mload(add(vector, offset)), Q)
                    if subtract { product := sub(Q, product) }
                    let dest := add(accumulator, offset)
                    mstore(dest, addmod(mload(dest), product, Q))
                    source := add(source, 3)
                }
            }
        }
        inverse(accumulator, roots);
        for (uint256 i; i < 256; i += 2) {
            packed[row * 128 + i / 2] = bytes1(uint8(
                useHint(accumulator[i], hints[i]) | (useHint(accumulator[i + 1], hints[i + 1]) << 4)
            ));
        }
    }
}
