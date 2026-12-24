const english = {
  demo: "Futures Demo (simulation)", loading: "Checking service status", marketPosition: "Market and position",
  market: "Market", unknown: "Unavailable", connect: "Connect / refresh wallet", marketState: "Market status",
  markPrice: "Current price", positionState: "Position", entry: "Entry price", margin: "Position margin",
  leverageLabel: "Leverage", maintenance: "Maintenance margin", liquidation: "Estimated liquidation price",
  pnl: "Unrealized PnL", order: "Order", action: "Action", open: "Open position", increase: "Increase position",
  reduce: "Partially reduce", close: "Close position", addMargin: "Add margin", removeMargin: "Remove margin",
  approve: "Approve collateral", deposit: "Deposit margin", funding: "Settle funding", withdraw: "Withdraw available collateral",
  side: "Side", amount: "Margin / collateral amount", size: "Position notional (USD)",
  leverage: "Target leverage (optional)", slippage: "Price tolerance (bps)", review: "Review order", send: "Confirm in wallet",
  risk: "Liquidation · Insurance · ADL", riskHash: "Liquidation or ADL transaction hash",
  verifyRisk: "Check finalized record", history: "Transaction history", txHash: "Recovery transaction hash",
};

export function mountFuturesCopy(doc) {
  const picker = doc.getElementById("language");
  const original = [...doc.querySelectorAll("[data-copy]")].map(node => [node, node.textContent]);
  const text = (ko, en) => picker.value === "en" ? en : ko;
  function render() {
    doc.documentElement.lang = picker.value;
    for (const [node, ko] of original) {
      if (node.hasAttribute("data-copy")) node.textContent = text(ko, english[node.dataset.copy]);
    }
    window.dispatchEvent(new CustomEvent("lqc:localechange"));
  }
  try { picker.value = localStorage.getItem("lqc-flow-locale") === "en" ? "en" : "ko"; } catch { picker.value = "ko"; }
  picker.addEventListener("change", () => {
    try { localStorage.setItem("lqc-flow-locale", picker.value); } catch { /* Keep the current selection. */ }
    render();
  });
  render();
  return text;
}

export function metric(value, format, missing) {
  return value == null ? missing : format(value);
}
