import{R as t,r as s}from"./index-D4H_InIO.js";import{C as m}from"./Card-TOiEpQWc.js";const v={title:"Settle/Card",component:m};function D(){const[o,n]=s.useState(!1);return s.useEffect(()=>{const r=setTimeout(()=>n(!0),300);return()=>clearTimeout(r)},[]),o?t.createElement(m,{title:"Loaded"},t.createElement("p",null,"Settled content.")):t.createElement("p",{className:"fx-skeleton"},"Loading…")}const a={render:()=>t.createElement(D,null)},c={args:{title:"Phone",children:t.createElement("p",null,"Declared phone viewport.")},parameters:{viewport:{defaultViewport:"iphone12"}}};function P(){const[o,n]=s.useState("asking");return s.useEffect(()=>{const r=e=>fetch(e,{mode:"no-cors"}).then(()=>"reached",()=>"refused");fetch("other-port.txt").then(e=>e.ok?e.text():"",()=>"").then(e=>Promise.all([r("http://example.com/design-kit-fixture"),.../^\d+$/.test(e.trim())?[r(`http://127.0.0.1:${e.trim()}/design-kit-fixture`)]:[]])).then(e=>n(e.join(" ")))},[]),t.createElement(m,{title:"Remote"},t.createElement("p",{className:"fx-remote"},o))}const l={render:()=>t.createElement(P,null)};function T(){const[o,n]=s.useState(!1);return s.useEffect(()=>{var r;for(const e of document.styleSheets)if(((r=e.ownerNode)==null?void 0:r.localName)==="style")for(const i of e.cssRules)i.selectorText===".sb-show-main.sb-main-padded"&&(i.style.borderColor="rgb(1, 2, 3)");n(!0)},[]),t.createElement(m,{title:"Restyled"},t.createElement("p",null,o?"Border restyled.":"Restyling…"))}const d={render:()=>t.createElement(T,null)};var u,p,f;a.parameters={...a.parameters,docs:{...(u=a.parameters)==null?void 0:u.docs,source:{originalSource:`{
  render: () => <Delayed />
}`,...(f=(p=a.parameters)==null?void 0:p.docs)==null?void 0:f.source}}};var h,E,y;c.parameters={...c.parameters,docs:{...(h=c.parameters)==null?void 0:h.docs,source:{originalSource:`{
  args: {
    title: "Phone",
    children: <p>Declared phone viewport.</p>
  },
  parameters: {
    viewport: {
      defaultViewport: "iphone12"
    }
  }
}`,...(y=(E=c.parameters)==null?void 0:E.docs)==null?void 0:y.source}}};var R,g,S;l.parameters={...l.parameters,docs:{...(R=l.parameters)==null?void 0:R.docs,source:{originalSource:`{
  render: () => <Remote />
}`,...(S=(g=l.parameters)==null?void 0:g.docs)==null?void 0:S.source}}};var x,w,k;d.parameters={...d.parameters,docs:{...(x=d.parameters)==null?void 0:x.docs,source:{originalSource:`{
  render: () => <Restyle />
}`,...(k=(w=d.parameters)==null?void 0:w.docs)==null?void 0:k.source}}};const C=["Timer","Phone","OtherHost","Restyled"];export{l as OtherHost,c as Phone,d as Restyled,a as Timer,C as __namedExportsOrder,v as default};
