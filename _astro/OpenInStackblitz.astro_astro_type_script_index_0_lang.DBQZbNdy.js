const O="https://stackblitz.com",b=["angular-cli","create-react-app","html","javascript","node","polymer","typescript","vue"],C=["project","search","ports","settings"],F=["light","dark"],L=["editor","preview"],S={clickToLoad:e=>l("ctl",e),devToolsHeight:e=>T("devtoolsheight",e),forceEmbedLayout:e=>l("embed",e),hideDevTools:e=>l("hidedevtools",e),hideExplorer:e=>l("hideExplorer",e),hideNavigation:e=>l("hideNavigation",e),openFile:e=>p("file",e),showSidebar:e=>M("showSidebar",e),sidebarView:e=>f("sidebarView",e,C),startScript:e=>p("startScript",e),terminalHeight:e=>T("terminalHeight",e),theme:e=>f("theme",e,F),view:e=>f("view",e,L),zenMode:e=>l("zenMode",e),organization:e=>`${p("orgName",e?.name)}&${p("orgProvider",e?.provider)}`,crossOriginIsolated:e=>l("corp",e)};function j(e={}){const t=Object.entries(e).map(([n,r])=>r!=null&&S.hasOwnProperty(n)?S[n](r):"").filter(Boolean);return t.length?`?${t.join("&")}`:""}function l(e,t){return t===!0?`${e}=1`:""}function M(e,t){return typeof t=="boolean"?`${e}=${t?"1":"0"}`:""}function T(e,t){if(typeof t=="number"&&!Number.isNaN(t)){const n=Math.min(100,Math.max(0,t));return`${e}=${encodeURIComponent(Math.round(n))}`}return""}function f(e,t="",n=[]){return n.includes(t)?`${e}=${encodeURIComponent(t)}`:""}function p(e,t){return(Array.isArray(t)?t:[t]).filter(r=>typeof r=="string"&&r.trim()!=="").map(r=>`${e}=${encodeURIComponent(r)}`).join("&")}function I(){return Math.random().toString(36).slice(2,6)+Math.random().toString(36).slice(2,6)}function g(e,t){return`${P(t)}${e}${j(t)}`}function y(e,t){const n={forceEmbedLayout:!0};return t&&typeof t=="object"&&Object.assign(n,t),`${P(n)}${e}${j(n)}`}function P(e={}){return(typeof e.origin=="string"?e.origin:O).replace(/\/$/,"")}function _(e,t,n){if(!t||!e||!e.parentNode)throw new Error("Invalid Element");e.id&&(t.id=e.id),e.className&&(t.className=e.className),U(t,n),R(e,t,n),e.replaceWith(t)}function w(e){if(typeof e=="string"){const t=document.getElementById(e);if(!t)throw new Error(`Could not find element with id '${e}'`);return t}else if(e instanceof HTMLElement)return e;throw new Error(`Invalid element: ${e}`)}function E(e){return e&&e.newWindow===!1?"_self":"_blank"}function U(e,t={}){const n=Object.hasOwnProperty.call(t,"height")?`${t.height}`:"300",r=Object.hasOwnProperty.call(t,"width")?`${t.width}`:void 0;e.setAttribute("height",n),r?e.setAttribute("width",r):e.setAttribute("style","width:100%;")}function R(e,t,n={}){const r=e.allow?.split(";")?.map(i=>i.trim())??[];n.crossOriginIsolated&&!r.includes("cross-origin-isolated")&&r.push("cross-origin-isolated"),r.length>0&&(t.allow=r.join("; "))}class k{constructor(t){this.pending={},this.port=t,this.port.onmessage=this.messageListener.bind(this)}request({type:t,payload:n}){return new Promise((r,i)=>{const o=I();this.pending[o]={resolve:r,reject:i},this.port.postMessage({type:t,payload:{...n,__reqid:o}})})}messageListener(t){if(typeof t.data.payload?.__reqid!="string")return;const{type:n,payload:r}=t.data,{__reqid:i,__success:o,__error:a}=r;this.pending[i]&&(o?this.pending[i].resolve(this.cleanResult(r)):this.pending[i].reject(a?`${n}: ${a}`:n),delete this.pending[i])}cleanResult(t){const n={...t};return delete n.__reqid,delete n.__success,delete n.__error,Object.keys(n).length?n:null}}class q{constructor(t,n){this.editor={openFile:r=>this._rdc.request({type:"SDK_OPEN_FILE",payload:{path:r}}),setCurrentFile:r=>this._rdc.request({type:"SDK_SET_CURRENT_FILE",payload:{path:r}}),setTheme:r=>this._rdc.request({type:"SDK_SET_UI_THEME",payload:{theme:r}}),setView:r=>this._rdc.request({type:"SDK_SET_UI_VIEW",payload:{view:r}}),showSidebar:(r=!0)=>this._rdc.request({type:"SDK_TOGGLE_SIDEBAR",payload:{visible:r}})},this.preview={origin:"",getUrl:()=>this._rdc.request({type:"SDK_GET_PREVIEW_URL",payload:{}}).then(r=>r?.url??null),setUrl:(r="/")=>{if(typeof r!="string"||!r.startsWith("/"))throw new Error(`Invalid argument: expected a path starting with '/', got '${r}'`);return this._rdc.request({type:"SDK_SET_PREVIEW_URL",payload:{path:r}})}},this._rdc=new k(t),Object.defineProperty(this.preview,"origin",{value:typeof n.previewOrigin=="string"?n.previewOrigin:null,writable:!1})}applyFsDiff(t){const n=r=>r!==null&&typeof r=="object";if(!n(t)||!n(t.create))throw new Error("Invalid diff object: expected diff.create to be an object.");if(!Array.isArray(t.destroy))throw new Error("Invalid diff object: expected diff.destroy to be an array.");return this._rdc.request({type:"SDK_APPLY_FS_DIFF",payload:t})}getDependencies(){return this._rdc.request({type:"SDK_GET_DEPS_SNAPSHOT",payload:{}})}getFsSnapshot(){return this._rdc.request({type:"SDK_GET_FS_SNAPSHOT",payload:{}})}}const h=[];class H{constructor(t){this.id=I(),this.element=t,this.pending=new Promise((n,r)=>{const i=({data:s,ports:c})=>{s?.action==="SDK_INIT_SUCCESS"&&s.id===this.id&&(this.vm=new q(c[0],s.payload),n(this.vm),a())},o=()=>{this.element.contentWindow?.postMessage({action:"SDK_INIT",id:this.id},"*")};function a(){window.clearInterval(u),window.removeEventListener("message",i)}window.addEventListener("message",i),o();let d=0;const u=window.setInterval(()=>{if(this.vm){a();return}if(d>=20){a(),r("Timeout: Unable to establish a connection with the StackBlitz VM"),h.forEach((s,c)=>{s.id===this.id&&h.splice(c,1)});return}d++,o()},500)}),h.push(this)}}const x=e=>{const t=e instanceof Element?"element":"id";return h.find(n=>n[t]===e)??null};function K(e,t){const n=document.createElement("input");return n.type="hidden",n.name=e,n.value=t,n}function V(e){return e.replace(/\[/g,"%5B").replace(/\]/g,"%5D")}function $({template:e,title:t,description:n,dependencies:r,files:i,settings:o}){if(!b.includes(e)){const s=b.map(c=>`'${c}'`).join(", ");console.warn(`Unsupported project.template: must be one of ${s}`)}const a=[],d=(s,c,D="")=>{a.push(K(s,typeof c=="string"?c:D))};d("project[title]",t),typeof n=="string"&&n.length>0&&d("project[description]",n),d("project[template]",e,"javascript"),r&&(e==="node"?console.warn("Invalid project.dependencies: dependencies must be provided as a 'package.json' file when using the 'node' template."):d("project[dependencies]",JSON.stringify(r))),o&&d("project[settings]",JSON.stringify(o)),Object.entries(i).forEach(([s,c])=>{d(`project[files][${V(s)}]`,c)});const u=document.createElement("form");return u.method="POST",u.setAttribute("style","display:none!important;"),u.append(...a),u}function z(e,t){const n=$(e);return n.action=y("/run",t),n.id="sb_run",`<!doctype html>
<html>
<head><title></title></head>
<body>
  ${n.outerHTML}
  <script>document.getElementById('${n.id}').submit();<\/script>
</body>
</html>`}function G(e,t){const n=$(e);n.action=g("/run",t),n.target=E(t),document.body.appendChild(n),n.submit(),document.body.removeChild(n)}function m(e){return e?.contentWindow?(x(e)??new H(e)).pending:Promise.reject("Provided element is not an iframe.")}function W(e,t){G(e,t)}function B(e,t){const n=g(`/edit/${e}`,t),r=E(t);window.open(n,r)}function J(e,t){const n=g(`/github/${e}`,t),r=E(t);window.open(n,r)}function X(e,t,n){const r=w(e),i=z(t,n),o=document.createElement("iframe");return _(r,o,n),o.contentDocument?.write(i),m(o)}function Y(e,t,n){const r=w(e),i=document.createElement("iframe");return i.src=y(`/edit/${t}`,n),_(r,i,n),m(i)}function Q(e,t,n){const r=w(e),i=document.createElement("iframe");return i.src=y(`/github/${t}`,n),_(r,i,n),m(i)}const Z={connect:m,embedGithubProject:Q,embedProject:X,embedProjectId:Y,openGithubProject:J,openProject:W,openProjectId:B},ee=`<!DOCTYPE html>\r
<html lang="en">\r
  <head>\r
    <meta charset="UTF-8" />\r
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\r
    <title>three.ez example</title>\r
    <style>\r
      html,\r
      body {\r
        height: 100%;\r
        margin: 0;\r
        overflow: hidden;\r
        overscroll-behavior: none;\r
      }\r
\r
      canvas {\r
        width: 100%;\r
        height: 100%;\r
        display: block;\r
        touch-action: none;\r
        user-select: none;\r
      }\r
    </style>\r
  </head>\r
  <body>\r
    <script type="module" src="/src/index.ts"><\/script>\r
  </body>\r
</html>\r
`,te=`{\r
  "type": "module",\r
  "scripts": {\r
    "dev": "vite",\r
    "build": "tsc && vite build",\r
    "preview": "vite preview"\r
  },\r
  "dependencies": {\r
    "@three.ez/main": "*",\r
    "@three.ez/instanced-mesh": "*",\r
    "three": "*"\r
  },\r
  "devDependencies": {\r
    "@types/three": "*",\r
    "typescript": "*",\r
    "vite": "*"\r
  }\r
}`,ne=`{\r
  "compilerOptions": {\r
    "target": "ES2022",\r
    "module": "NodeNext",\r
    "moduleResolution": "NodeNext",\r
    "strict": true,\r
    "noImplicitOverride": true,\r
    "strictNullChecks": false,\r
    "stripInternal": true,\r
    "esModuleInterop": true,\r
    "noImplicitAny": false,\r
    "skipLibCheck": true\r
  }\r
}`,re={"package.json":te,"index.html":ee,"tsconfig.json":ne},N=document.querySelectorAll("[open-stackblitz-btn]"),v=JSON.parse(N[0].getAttribute("data-files")??"{}"),A={};for(const e in v){const t=`src/${e}`;A[t]=v[e]}const ie=()=>{Z.openProject({title:"Some title",description:"Some description",files:{...re,...A},template:"node"},{openFile:"src/index.ts"})};N[0].addEventListener("click",()=>ie());
