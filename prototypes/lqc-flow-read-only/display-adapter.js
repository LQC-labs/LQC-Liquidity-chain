(function (root) {
  "use strict";

  const integer = (value, signed = false) => {
    const shape = signed ? /^(?:0|-?[1-9]\d*)$/ : /^(?:0|[1-9]\d*)$/;
    if (typeof value !== "string" || !shape.test(value) || value.length > 79) throw Error("Invalid raw units");
    const parsed = BigInt(value);
    if (parsed >= 2n ** 256n || parsed <= -(2n ** 256n)) throw Error("Raw units overflow");
    return parsed;
  };
  const optional = value => value === null ? null : integer(value);
  function decimal(units, decimals) {
    if (units === null) return null;
    if (typeof units !== "bigint" || !Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw Error("Invalid precision");
    const digits = (units < 0n ? -units : units).toString().padStart(decimals+1,"0");
    const fractional = decimals ? digits.slice(-decimals).replace(/0+$/,"") : "";
    const whole = decimals ? digits.slice(0,-decimals) : digits;
    return (units < 0n ? "-" : "") + whole + (fractional ? "."+fractional : "");
  }
  const total = rows => rows.some(row=>row.usdCents===null || row.relationship==="unknown")
    ? null : rows.reduce((a,b)=>a+(b.relationship==="included" ? 0n : b.usdCents),0n);

  function adapt(input) {
    if (input.scope !== "synthetic" || input.chainId !== 97 || input.valuation?.currency !== "USD" ||
        input.valuation?.source !== "fixture-v1" || !Number.isFinite(Date.parse(input.valuation.at))) throw Error("Invalid fixture context");
    const tokens = new Map();
    const addresses = new Set();
    for (const token of input.tokens) {
      if (typeof token.id !== "string" || typeof token.symbol !== "string" || tokens.has(token.id) ||
          !/^(native|0x[a-f0-9]{40})$/.test(token.address) || addresses.has(token.address) ||
          !Number.isInteger(token.decimals) || token.decimals<0 || token.decimals>36) throw Error("Invalid fixture token");
      tokens.set(token.id,token); addresses.add(token.address);
    }
    const get = id => { const token=tokens.get(id); if(!token) throw Error("Unknown fixture token"); return token; };
    const held = new Map();
    const ids = new Map();
    const groups = new Map();
    const reservations = new Map();
    const separateWithSource = [];
    const markConflict = (record, prior) => {
      record.relationship="unknown";
      prior.relationship="unknown";
    };
    const label = value => typeof value === "string" && /^[a-zA-Z0-9_-]+$/.test(value);
    const entries = (rows,debt) => rows.map(row=>{
      const token=get(row.token);
      const owner = debt ? "account" : row.holder;
      const bucket = debt ? "debt" : row.bucket;
      if (!["wallet","account"].includes(owner) || !["available","reserved","collateral","margin","debt"].includes(bucket) ||
          (!debt && bucket==="debt") || (owner==="wallet"&&bucket!=="available")) throw Error("Invalid holding scope");
      const scope=[input.chainId,owner,token.address].join(":");
      const included=Object.hasOwn(row,"includedIn");
      const explicitSource=Object.hasOwn(row,"sourceId");
      const source=label(row.sourceId) ? row.sourceId : null;
      const reservation=label(row.reservationId) ? row.reservationId : null;
      const units=optional(row.units);
      const usdCents=optional(row.usdCents);
      if (units===null && usdCents!==null) throw Error("Unverified valuation");
      const record={id:row.id,holder:owner,bucket,asset:token.symbol,quantity:decimal(units,token.decimals),usdCents,
        relationship:"separate"};
      const evidence={record,scope,source,units,include:included ? row.includedIn : undefined};
      const invalidMetadata = explicitSource && !source || Object.hasOwn(row,"reservationId") && !reservation ||
        included && (!label(row.includedIn) || bucket!=="reserved") ||
        Object.hasOwn(row,"reservationId") && bucket!=="reserved";
      if (!label(row.id) || invalidMetadata) record.relationship="unknown";
      if (label(row.id)) {
        if (ids.has(row.id)) markConflict(record,ids.get(row.id).record);
        else ids.set(row.id,evidence);
      }
      if (!invalidMetadata) {
        const key=JSON.stringify([scope,bucket,included ? row.includedIn : source,reservation]);
        if (held.has(key)) markConflict(record,held.get(key));
        else held.set(key,record);
      }
      if (bucket==="reserved" && reservation) {
        const key=JSON.stringify([scope,reservation]);
        if (reservations.has(key)) markConflict(record,reservations.get(key));
        else reservations.set(key,record);
      }
      if (!included && bucket==="reserved" && source) separateWithSource.push(evidence);
      if (included && label(row.includedIn)) {
        if (!groups.has(row.includedIn)) groups.set(row.includedIn,[]);
        groups.get(row.includedIn).push(evidence);
      }
      return record;
    });
    const assets=entries(input.assets,false);
    const debt=entries(input.debt,true);
    for (const reserve of separateWithSource) {
      for (const other of ids.values()) {
        if (other.record.bucket==="available" && other.scope===reserve.scope && other.source===reserve.source) {
          reserve.record.relationship="unknown";
        }
      }
    }
    for (const [id,children] of groups) {
      const parent=ids.get(id);
      let units=0n, cents=0n;
      const matches=parent?.record.bucket==="available" && parent.record.relationship!=="unknown" &&
        parent.units!==null && parent.record.usdCents!==null && children.every(child=>{
          if (child.scope!==parent.scope || child.source && child.source!==parent.source ||
              child.record.relationship==="unknown" || child.units===null || child.record.usdCents===null) return false;
          units+=child.units;
          cents+=child.record.usdCents;
          return true;
        });
      const valid=matches && units<=parent.units && cents<=parent.record.usdCents;
      if (valid) parent.record.relationship="contains";
      for (const child of children) child.record.relationship=valid ? "included" : "unknown";
    }
    const q=input.quote;
    const tokenIn=get(q.tokenIn), tokenOut=get(q.tokenOut), native=get("tBNB");
    const amountIn=integer(q.amountIn), expected=integer(q.expected), minimum=integer(q.minimum), deposit=integer(q.deposit);
    if (tokenIn.address===tokenOut.address || amountIn===0n || expected<minimum || minimum<deposit) throw Error("Invalid quote amounts");
    const gross=total(assets), debtValue=total(debt);
    const usd = value => decimal(integer(value,true),get("USDC").decimals);
    return {wallet:input.wallet,account:input.account,valuation:input.valuation,assets,debt,
      totals:{gross,debt:debtValue,net:gross===null||debtValue===null?null:gross-debtValue},
      quote:{tokenIn:tokenIn.symbol,tokenOut:tokenOut.symbol,amountIn:decimal(amountIn,tokenIn.decimals),
        expected:decimal(expected,tokenOut.decimals),minimum:decimal(minimum,tokenOut.decimals),deposit:decimal(deposit,tokenOut.decimals),
        remainder:decimal(expected-deposit,tokenOut.decimals),fee:decimal(optional(q.fee),tokenOut.decimals),
        slippage:decimal(integer(q.slippageBps),2),gas:decimal(optional(q.gas),native.decimals),
        lendingGas:decimal(optional(q.lendingGas),native.decimals),futuresGas:decimal(optional(q.futuresGas),native.decimals)},
      lending:{...input.lending,collateral:usd(input.lending.collateral),debt:usd(input.lending.debt),repayment:usd(input.lending.repayment)},
      futures:{...input.futures,margin:usd(input.futures.margin),position:usd(input.futures.position),pnl:usd(input.futures.pnl)}
    };
  }

  const api=Object.freeze({adapt,decimal,total});
  if (typeof module === "object") module.exports=api;
  else root.LQC_DISPLAY_ADAPTER=api;
})(globalThis);
