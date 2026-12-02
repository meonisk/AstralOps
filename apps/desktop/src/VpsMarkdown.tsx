import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

function projectFile(href:string,root:string){
  let path:string;
  try{path=decodeURIComponent(href.split(/[?#]/,1)[0]);}catch{return;}
  if(!path || /[\\\u0000-\u001f]/.test(path) || path.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(path))return;
  if(path.startsWith("/")){
    const prefix=[root,"/workspace","/work"].map(p=>p.replace(/\/$/,"")+"/").find(p=>path.startsWith(p));
    if(!prefix)return;
    path=path.slice(prefix.length);
  }
  const parts=path.split("/").filter(p=>p && p!==".");
  if(parts.length && !parts.includes(".."))return parts.join("/");
}
export default function VpsMarkdown({text,root,openFile}:{text:string;root:string;openFile:(path:string)=>void}){
  return <Markdown skipHtml remarkPlugins={[remarkGfm]} allowedElements={["p","strong","em","del","ul","ol","li","pre","code","blockquote","h1","h2","h3","h4","h5","h6","br","hr","a","table","thead","tbody","tr","th","td"]} unwrapDisallowed
    components={{table:({children})=><div className="chat-table-scroll" tabIndex={0} role="region" aria-label="Таблица ответа"><table>{children}</table></div>,
      a:({href,children})=>{
        if(!href)return <>{children}</>;
        if(/^https?:\/\//i.test(href))return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
        const path=projectFile(href,root);
        return path?<button type="button" className="chat-file-link" title={path} onClick={()=>openFile(path)}>{children}</button>:<>{children}</>;
      }}}>{text}</Markdown>;
}
