/**
 * The phone page's styles, from the design tokens' values (`app/styles/brand/foundation.css` and
 * `app/globals.css`): the same neutrals and the same blue, in light and dark, and 44 px targets.
 * Telegram's own theme colours win where the app passes them in.
 */
export const viewerStyle = `
:root{--bg:oklch(1 0 0);--fg:oklch(0.145 0 0);--muted:oklch(0.556 0 0);--line:oklch(0.922 0 0);--primary:#007aff;--on-primary:#fff;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:oklch(0.145 0 0);--fg:oklch(0.985 0 0);--muted:oklch(0.708 0 0);--line:oklch(1 0 0 / 10%);--primary:#0a84ff}}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;height:100%;background:var(--tg-theme-bg-color,var(--bg));color:var(--tg-theme-text-color,var(--fg));font:15px/1.35 -apple-system,system-ui,sans-serif;overflow:hidden;overscroll-behavior:none;touch-action:none}
#bar{position:fixed;top:0;left:0;right:0;height:calc(44px + env(safe-area-inset-top));padding:env(safe-area-inset-top) 12px 0;display:flex;align-items:center;gap:8px;border-bottom:1px solid var(--line);background:inherit;z-index:3}
#host{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:40%}
#chip{flex:1;font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ring{width:28px;height:28px;transform:rotate(-90deg)}#ring circle{fill:none;stroke-width:4}#ring .track{stroke:var(--line)}#ring .left{stroke:var(--primary);stroke-dasharray:94.25;stroke-dashoffset:0;transition:stroke-dashoffset 1s linear}
#stage{position:fixed;left:0;right:0;top:calc(44px + env(safe-area-inset-top));bottom:calc(56px + env(safe-area-inset-bottom));overflow:hidden}
#screen{position:absolute;left:0;top:0;width:100%;height:100%;transform-origin:0 0;touch-action:none;background:#fff}
#proxy{position:absolute;opacity:0.01;border:0;padding:0;margin:0;background:transparent;color:transparent;caret-color:transparent;font-size:16px;width:1px;height:1px;left:-10px;top:-10px}
#gate{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:24px;background:var(--tg-theme-bg-color,var(--bg));z-index:5;text-align:center}
#gate h1{font-size:20px;margin:0}
button,#sitelink{min-height:44px;min-width:44px;border-radius:12px;border:1px solid var(--line);padding:0 16px;font:inherit;font-weight:600;background:transparent;color:inherit;text-decoration:none;display:inline-flex;align-items:center;justify-content:center}
button.primary{background:var(--tg-theme-button-color,var(--primary));color:var(--tg-theme-button-text-color,var(--on-primary));border-color:transparent}
#actions{position:fixed;left:0;right:0;bottom:0;height:calc(56px + env(safe-area-inset-bottom));padding:6px 12px env(safe-area-inset-bottom);display:flex;gap:8px;align-items:center;border-top:1px solid var(--line);background:var(--tg-theme-bg-color,var(--bg));z-index:4}
#done,#takebtn{flex:1}
#menu{position:absolute;right:12px;bottom:calc(60px + env(safe-area-inset-bottom));display:flex;flex-direction:column;gap:4px;padding:8px;border:1px solid var(--line);border-radius:14px;background:var(--tg-theme-bg-color,var(--bg));min-width:240px}
#menu button,#menu a{justify-content:flex-start;border:0}
#keeprow{display:flex;align-items:center;gap:8px;min-height:44px;padding:0 16px}
#notice{position:fixed;left:12px;right:12px;top:calc(52px + env(safe-area-inset-top));padding:10px 14px;border-radius:12px;background:var(--fg);color:var(--bg);z-index:6}
#net{position:fixed;left:50%;transform:translateX(-50%);top:calc(52px + env(safe-area-inset-top));padding:6px 14px;border-radius:999px;background:var(--fg);color:var(--bg);font-size:13px;font-weight:600;z-index:6;white-space:nowrap}
button,#sitelink,#menu,#actions{touch-action:manipulation;-webkit-user-select:none;user-select:none}
.tapdot{position:absolute;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:50%;background:var(--primary);opacity:.35;pointer-events:none;z-index:2;animation:tapdot .45s ease-out forwards}
@keyframes tapdot{from{transform:scale(.4);opacity:.45}to{transform:scale(1.4);opacity:0}}
@media (prefers-reduced-motion:reduce){.tapdot{animation:none;opacity:.3}}
[hidden]{display:none!important}
`;
