/**
 * The one script a hosted page runs (wave 4, A; decision HP6). The server allows it by its hash
 * and nothing else, so nothing a page the agent read can run here. It reads its words from the
 * page's own attributes, so the copy can change without the hash changing. On the owner's page it
 * asks before making a share link, shows the link with a way to send or copy it, and can stop the
 * sharing; on a shared copy it only copies the link.
 *
 * Since wave 6 (6E, decision PR3) the page also opens inside Telegram as a Mini App. There it
 * tells Telegram it is ready and takes the whole height, through Telegram's own event bridge and
 * never telegram.org's script, and "Send" opens Telegram's own chat picker with the share link.
 * Framed in Telegram's web app, it posts only to the origin the page names in `data-frame`, which
 * the server takes from the channel adapter, as its policy's frame-ancestors are.
 * Opened at `#share` (the chat's [Share] button), the owner's page goes straight to the share
 * step, which still asks first. A shared copy's "Copy link" hands on the page's own address and
 * nothing after it.
 */
export const pageScript =
  '(()=>{const g=i=>document.getElementById(i),box=g("sharebox"),note=g("sharenote"),h=new URLSearchParams(location.hash.slice(1)),inTg=(h.get("tgWebAppData")||"").length>0;const tg=(t,d)=>{const b=JSON.stringify(d||{});try{if(window.TelegramWebviewProxy){window.TelegramWebviewProxy.postEvent(t,b);return true}const fo=document.body.dataset.frame||"";if(window.parent!==window&&fo){window.parent.postMessage(JSON.stringify({eventType:t,eventData:d||{}}),fo);return true}}catch(e){}return false};if(inTg){tg("web_app_ready");tg("web_app_expand")}if(!box)return;const say=t=>{if(note)note.textContent=t||""};const show=(i,v)=>{const e=g(i);if(e)e.hidden=!v};const on=(i,f)=>{const e=g(i);if(e)e.addEventListener("click",f)};const post=async p=>{const r=await fetch(location.pathname.replace(/\\/$/,"")+p,{method:"POST",headers:{"x-page-action":"1"},credentials:"omit",cache:"no-store"});if(!r.ok)throw new Error(String(r.status));return r.json()};let link="";const send=async u=>{try{if(inTg&&tg("web_app_open_tg_link",{path_full:"/share/url?url="+encodeURIComponent(u)+"&text="+encodeURIComponent(document.title)}))return;if(navigator.share){await navigator.share({title:document.title,url:u});return}await navigator.clipboard.writeText(u);say(box.dataset.copied)}catch(e){}};const ask=()=>{show("shareask",true);show("share",false);say("")};on("share",ask);on("sharecancel",()=>{show("shareask",false);show("share",true)});on("sharemake",async()=>{try{const j=await post("/share");link=String(j.url||"");const f=g("sharelink");if(f)f.value=link;show("shareask",false);show("sharedone",true);show("stopshare",true);show("sharestate",true)}catch(e){say(box.dataset.failed)}});on("sharesend",()=>send(link));on("sharecopy",async()=>{try{await navigator.clipboard.writeText(link);say(box.dataset.copied)}catch(e){const f=g("sharelink");if(f)f.select()}});on("stopshare",async()=>{try{await post("/unshare");link="";show("sharedone",false);show("stopshare",false);show("sharestate",false);show("share",true);say(box.dataset.stopped)}catch(e){say(box.dataset.failed)}});on("copylink",()=>send(location.origin+location.pathname));if(h.has("share")&&g("share")&&!g("share").hidden)ask()})();';

/** An origin a page may be framed by: https and a host, nothing else (PR3). */
export const frameOrigin = /^https:\/\/[a-z0-9.-]+$/u;

/**
 * The policy a page is served under: pictures only as `data:`, styles inline, this one script by
 * its hash, and a fetch only back to this server, on the owner's page alone. Nothing else loads.
 * Framed only by the channel apps that open our pages inside themselves (`appFrameOrigins`, PR3),
 * and by nobody where none is given.
 */
export function pageContentPolicy(
  scriptHash: string,
  mayFetch: boolean,
  frameAncestors: readonly string[] = []
) {
  const frames = frameAncestors.filter((origin) => frameOrigin.test(origin));
  return `default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-${scriptHash}'; ${mayFetch ? "connect-src 'self'; " : ""}base-uri 'none'; form-action 'none'; frame-ancestors ${frames.length > 0 ? frames.join(" ") : "'none'"}`;
}
