// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @dev SHAKE sponge over Keccak-f[1600]. Rates are expressed in bytes.
library Shake {
    // Round constants in big-endian order, one word per round.
    bytes private constant RC = hex"00000000000000010000000000008082800000000000808a8000000080008000000000000000808b000000008000000180000000800080818000000000008009000000000000008a00000000000000880000000080008009000000008000000a000000008000808b800000000000008b8000000000008089800000000000800380000000000080028000000000000080000000000000800a800000008000000a8000000080008081800000000000808000000000800000018000000080008008";

    struct Sponge {
        uint64[25] lanes;
        uint64[25] scratch;
        uint256 rate;
        uint256 offset;
    }

    function permute(uint64[25] memory a, uint64[25] memory b) private pure {
        bytes memory constants = RC;
        assembly ("memory-safe") {
            function rot64(x, n) -> y {
                y := and(or(shl(n,x),shr(sub(64,n),x)),0xffffffffffffffff)
            }
            function column(ptr, offset) -> parity {
                let col := add(ptr,offset)
                parity := xor(xor(xor(mload(col),mload(add(col,160))),mload(add(col,320))),
                    xor(mload(add(col,480)),mload(add(col,640))))
            }
            for { let round := 0 } lt(round,24) { round := add(round,1) } {
                // Theta computes the parity of each five-lane column.
                let c0 := column(a,0)
                let c1 := column(a,32)
                let c2 := column(a,64)
                let c3 := column(a,96)
                let c4 := column(a,128)
                // Rho and Pi use fixed lane rotations and destinations.
                { let d := xor(c4,rot64(c1,1))
                  mstore(add(b,0),rot64(xor(mload(add(a,0)),d),0))
                  mstore(add(b,512),rot64(xor(mload(add(a,160)),d),36))
                  mstore(add(b,224),rot64(xor(mload(add(a,320)),d),3))
                  mstore(add(b,736),rot64(xor(mload(add(a,480)),d),41))
                  mstore(add(b,448),rot64(xor(mload(add(a,640)),d),18))
                }
                { let d := xor(c0,rot64(c2,1))
                  mstore(add(b,320),rot64(xor(mload(add(a,32)),d),1))
                  mstore(add(b,32),rot64(xor(mload(add(a,192)),d),44))
                  mstore(add(b,544),rot64(xor(mload(add(a,352)),d),10))
                  mstore(add(b,256),rot64(xor(mload(add(a,512)),d),45))
                  mstore(add(b,768),rot64(xor(mload(add(a,672)),d),2))
                }
                { let d := xor(c1,rot64(c3,1))
                  mstore(add(b,640),rot64(xor(mload(add(a,64)),d),62))
                  mstore(add(b,352),rot64(xor(mload(add(a,224)),d),6))
                  mstore(add(b,64),rot64(xor(mload(add(a,384)),d),43))
                  mstore(add(b,576),rot64(xor(mload(add(a,544)),d),15))
                  mstore(add(b,288),rot64(xor(mload(add(a,704)),d),61))
                }
                { let d := xor(c2,rot64(c4,1))
                  mstore(add(b,160),rot64(xor(mload(add(a,96)),d),28))
                  mstore(add(b,672),rot64(xor(mload(add(a,256)),d),55))
                  mstore(add(b,384),rot64(xor(mload(add(a,416)),d),25))
                  mstore(add(b,96),rot64(xor(mload(add(a,576)),d),21))
                  mstore(add(b,608),rot64(xor(mload(add(a,736)),d),56))
                }
                { let d := xor(c3,rot64(c0,1))
                  mstore(add(b,480),rot64(xor(mload(add(a,128)),d),27))
                  mstore(add(b,192),rot64(xor(mload(add(a,288)),d),20))
                  mstore(add(b,704),rot64(xor(mload(add(a,448)),d),39))
                  mstore(add(b,416),rot64(xor(mload(add(a,608)),d),8))
                  mstore(add(b,128),rot64(xor(mload(add(a,768)),d),14))
                }
                // Chi updates five lanes in a row, then Iota applies the round constant.
                for { let row := 0 } lt(row,800) { row := add(row,160) } {
                    let src := add(b,row)
                    let dst := add(a,row)
                    let b0 := mload(src)
                    let b1 := mload(add(src,32))
                    let b2 := mload(add(src,64))
                    let b3 := mload(add(src,96))
                    let b4 := mload(add(src,128))
                    mstore(dst,xor(b0,and(not(b1),b2)))
                    mstore(add(dst,32),xor(b1,and(not(b2),b3)))
                    mstore(add(dst,64),xor(b2,and(not(b3),b4)))
                    mstore(add(dst,96),xor(b3,and(not(b4),b0)))
                    mstore(add(dst,128),xor(b4,and(not(b0),b1)))
                }
                mstore(a,xor(mload(a),shr(192,mload(add(add(constants,32),mul(round,8))))))
            }
        }
    }

    function permuteBatch(uint256[25] memory a, uint256[25] memory b) private pure {
        bytes memory constants = RC;
        assembly ("memory-safe") {
            function rot64(x, n) -> y {
                let laneOnes := 0x0000000000000001000000000000000100000000000000010000000000000001
                let low := mul(sub(shl(n,1),1),laneOnes)
                y := or(and(shl(n,x),not(low)),and(shr(sub(64,n),x),low))
            }
            function column(ptr, offset) -> parity {
                let col := add(ptr,offset)
                parity := xor(xor(xor(mload(col),mload(add(col,160))),mload(add(col,320))),
                    xor(mload(add(col,480)),mload(add(col,640))))
            }
            for { let round := 0 } lt(round,24) { round := add(round,1) } {
                // Theta computes the parity of each five-lane column.
                let c0 := column(a,0)
                let c1 := column(a,32)
                let c2 := column(a,64)
                let c3 := column(a,96)
                let c4 := column(a,128)
                // Rho and Pi use fixed lane rotations and destinations.
                { let d := xor(c4,rot64(c1,1))
                  mstore(add(b,0),rot64(xor(mload(add(a,0)),d),0))
                  mstore(add(b,512),rot64(xor(mload(add(a,160)),d),36))
                  mstore(add(b,224),rot64(xor(mload(add(a,320)),d),3))
                  mstore(add(b,736),rot64(xor(mload(add(a,480)),d),41))
                  mstore(add(b,448),rot64(xor(mload(add(a,640)),d),18))
                }
                { let d := xor(c0,rot64(c2,1))
                  mstore(add(b,320),rot64(xor(mload(add(a,32)),d),1))
                  mstore(add(b,32),rot64(xor(mload(add(a,192)),d),44))
                  mstore(add(b,544),rot64(xor(mload(add(a,352)),d),10))
                  mstore(add(b,256),rot64(xor(mload(add(a,512)),d),45))
                  mstore(add(b,768),rot64(xor(mload(add(a,672)),d),2))
                }
                { let d := xor(c1,rot64(c3,1))
                  mstore(add(b,640),rot64(xor(mload(add(a,64)),d),62))
                  mstore(add(b,352),rot64(xor(mload(add(a,224)),d),6))
                  mstore(add(b,64),rot64(xor(mload(add(a,384)),d),43))
                  mstore(add(b,576),rot64(xor(mload(add(a,544)),d),15))
                  mstore(add(b,288),rot64(xor(mload(add(a,704)),d),61))
                }
                { let d := xor(c2,rot64(c4,1))
                  mstore(add(b,160),rot64(xor(mload(add(a,96)),d),28))
                  mstore(add(b,672),rot64(xor(mload(add(a,256)),d),55))
                  mstore(add(b,384),rot64(xor(mload(add(a,416)),d),25))
                  mstore(add(b,96),rot64(xor(mload(add(a,576)),d),21))
                  mstore(add(b,608),rot64(xor(mload(add(a,736)),d),56))
                }
                { let d := xor(c3,rot64(c0,1))
                  mstore(add(b,480),rot64(xor(mload(add(a,128)),d),27))
                  mstore(add(b,192),rot64(xor(mload(add(a,288)),d),20))
                  mstore(add(b,704),rot64(xor(mload(add(a,448)),d),39))
                  mstore(add(b,416),rot64(xor(mload(add(a,608)),d),8))
                  mstore(add(b,128),rot64(xor(mload(add(a,768)),d),14))
                }
                // Chi updates five lanes in a row, then Iota applies the round constant.
                for { let row := 0 } lt(row,800) { row := add(row,160) } {
                    let src := add(b,row)
                    let dst := add(a,row)
                    let b0 := mload(src)
                    let b1 := mload(add(src,32))
                    let b2 := mload(add(src,64))
                    let b3 := mload(add(src,96))
                    let b4 := mload(add(src,128))
                    mstore(dst,xor(b0,and(not(b1),b2)))
                    mstore(add(dst,32),xor(b1,and(not(b2),b3)))
                    mstore(add(dst,64),xor(b2,and(not(b3),b4)))
                    mstore(add(dst,96),xor(b3,and(not(b4),b0)))
                    mstore(add(dst,128),xor(b4,and(not(b0),b1)))
                }
                let rc :=  shr(192,mload(add(add(constants,32),mul(round,8))))
                mstore(a,xor(mload(a),mul(rc,0x0000000000000001000000000000000100000000000000010000000000000001)))
            }
        }
    }

    /// @dev Expand the first four columns in parallel. Each Keccak lane contains
    /// four independent 64-bit lanes, ordered from least to most significant.
    function matrixFour(bytes memory seed,uint256 row,uint256[256][5] memory vector,uint256[256] memory acc)
        internal pure
    {
        uint256[25] memory state;
        uint256[25] memory scratch;
        uint64[25] memory shared;
        absorb(shared,seed,0,32);
        uint256 repeat = 0x0000000000000001000000000000000100000000000000010000000000000001;
        for(uint256 i;i<4;++i) state[i]=uint256(shared[i])*repeat;
        state[4]=((0x1f0000|(row<<8))*repeat)|(uint256(1)<<64)|(uint256(2)<<128)|(uint256(3)<<192);
        state[20]=(uint256(1)<<63)*repeat;
        uint256[4] memory count;
        while (true) {
            permuteBatch(state,scratch);
            bool done=true;
            for(uint256 col;col<4;++col) {
                uint256 i=count[col];
                uint256 laneShift=col*64;
                uint256[256] memory poly=vector[col];
                for(uint256 p;p<168 && i<256;p+=3) {
                    uint256 shift=(p%8)*8;
                    uint256 word=uint256(uint64(state[p/8]>>laneShift))>>shift;
                    if(shift>40) word|=uint256(uint64(state[p/8+1]>>laneShift))<<(64-shift);
                    word&=0x7fffff;
                    if(word>=8380417) continue;
                    acc[i]=addmod(acc[i],mulmod(word,poly[i],8380417),8380417);
                    unchecked {++i;}
                }
                count[col]=i;
                if(i<256) done=false;
            }
            if(done) return;
        }
    }

    function init(bytes memory input, uint256 rate) internal pure returns (Sponge memory s) {
        s.rate = rate;
        uint256 cursor;
        uint256 remaining = input.length;
        uint64[25] memory lanes = s.lanes;
        while (remaining >= rate) {
            absorb(lanes, input, cursor, rate);
            permute(lanes,s.scratch);
            cursor += rate;
            remaining -= rate;
        }
        uint256 aligned = remaining & ~uint256(7);
        absorb(lanes,input,cursor,aligned);
        for (uint256 j=aligned; j<remaining; ++j) {
            lanes[j/8] ^= uint64(uint8(input[cursor+j])) << ((j%8)*8);
        }
        lanes[remaining/8] ^= uint64(0x1f) << ((remaining%8)*8);
        lanes[rate/8-1] ^= uint64(1) << 63;
        permute(lanes,s.scratch);
    }

    /// @dev XOR complete input lanes after converting to Keccak little-endian order.
    function absorb(uint64[25] memory lanes, bytes memory input,uint256 cursor,uint256 length) private pure {
        assembly ("memory-safe") {
            let ptr := add(add(input,32),cursor)
            for {let i:=0} lt(i,length) {i:=add(i,8)} {
                let word:=shr(192,mload(add(ptr,i)))
                word:=or(shl(8,and(word,0x00ff00ff00ff00ff)),and(shr(8,word),0x00ff00ff00ff00ff))
                word:=or(shl(16,and(word,0x0000ffff0000ffff)),and(shr(16,word),0x0000ffff0000ffff))
                word:=or(shl(32,and(word,0xffffffff)),shr(32,word))
                let lane:=add(lanes,shl(2,i))
                mstore(lane,xor(mload(lane),word))
            }
        }
    }

    function matrixProduct(Sponge memory s,uint256[256] memory vector,uint256[256] memory acc) internal pure {
        for (uint256 i; i<256;) {
            uint256 a = sample23(s);
            if (a>=8380417) continue;
            acc[i] = addmod(acc[i],mulmod(a,vector[i],8380417),8380417);
            unchecked {++i;}
        }
    }

    function sample23(Sponge memory s) private pure returns (uint256 value) {
        uint256 i = s.offset;
        if (i==168) {
            permute(s.lanes,s.scratch);
            i=0;
        }
        uint256 shift = (i%8)*8;
        uint256 word = uint256(s.lanes[i/8]) >> shift;
        if (shift>40) word |= uint256(s.lanes[i/8+1]) << (64-shift);
        value = word & 0x7fffff;
        s.offset=i+3;
    }

    function next(Sponge memory s) internal pure returns (uint8 value) {
        uint256 i = s.offset;
        if (i == s.rate) {
            permute(s.lanes,s.scratch);
            i = 0;
        }
        value = uint8(s.lanes[i/8] >> ((i%8)*8));
        s.offset = i+1;
    }

    function hash(bytes memory input, uint256 length) internal pure returns (bytes memory output) {
        Sponge memory s = init(input, 136);
        output = new bytes(length);
        for (uint256 i; i < length; ++i) output[i] = bytes1(next(s));
    }
}
