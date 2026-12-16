import { headers } from "next/headers";
import controlPlane from "@config/control-plane";
import { fillName } from "@core/turn/entry";

/**
 * Inside Telegram's app the memory page needs no code (decision PR5). The agent's own page kept
 * Telegram's signed opening in this tab when the button was pressed (`agent/channels/app-open.ts`);
 * here, once the session shows its code, it goes to the agent's server with the code's cookie, and
 * the page opens when the server finds both are the same person's. Used once, then dropped. Outside
 * Telegram nothing is kept, nothing is posted, and the code is the way in, as always.
 */
const appConfirmScript = `(function(){var d=null;try{d=sessionStorage.getItem("oi_app_open");sessionStorage.removeItem("oi_app_open")}catch(e){}if(!d)return;var n=document.getElementById("app-open-note");if(n)n.hidden=false;fetch("/app-open/confirm",{method:"POST",headers:{"content-type":"application/json"},credentials:"same-origin",cache:"no-store",body:JSON.stringify({initData:d})}).then(function(r){if(r.ok){location.replace("/memory");return}if(n)n.hidden=true}).catch(function(){if(n)n.hidden=true})})();`;

export async function AppConfirm() {
  // The page's policy runs only a script carrying this answer's nonce, which the proxy drew (RAP7).
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <>
      <p
        id="app-open-note"
        hidden
        className="type-supporting-body px-4 pt-6 text-center text-muted-foreground"
      >
        {fillName(controlPlane, controlPlane.copy.memoryPage.appOpening)}
      </p>
      {/* Our own fixed script, never a model's words. */}
      <script
        dangerouslySetInnerHTML={{ __html: appConfirmScript }}
        nonce={nonce}
      />
    </>
  );
}
