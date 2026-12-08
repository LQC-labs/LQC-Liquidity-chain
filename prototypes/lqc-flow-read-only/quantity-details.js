(() => {
  "use strict";
  const labels={
    fullQuantity:["전체 수량","Full quantity"], copyQuantity:["수량 복사","Copy quantity"],
    copiedQuantity:["수량을 복사했습니다.","Quantity copied."],
    copyUnavailable:["복사할 수 없습니다. 전체 수량을 직접 선택하세요.","Copy failed. Select the full quantity to copy it."],
  };
  const el=(tag,text,className)=>{
    const node=document.createElement(tag);
    if(text!==undefined)node.textContent=text;
    if(className)node.className=className;
    return node;
  };
  function quantityDetails(raw, language) {
    const t=key=>labels[key][language==="ko"?0:1];
    const details = el("details", undefined, "quantity-details");
    const copy = el("button",t("copyQuantity"));
    copy.type="button";
    const message=el("p",undefined,"quantity-copy-status");
    message.setAttribute("role","status");
    let pending=false;
    copy.addEventListener("click", async () => {
      if(pending)return;
      pending=true;
      try {
        await navigator.clipboard.writeText(raw);
        message.textContent=t("copiedQuantity");
      } catch {
        message.textContent=t("copyUnavailable");
      } finally {
        pending=false;
      }
    });
    details.append(el("summary",t("fullQuantity")),el("code",raw),copy,message);
    return details;
  }
  window.LQC_QUANTITY_DETAILS=quantityDetails;
})();
