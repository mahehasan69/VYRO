interface PagesEnv { VYRO_API_ORIGIN?: string; }
type SharedMedia={id:string;type:"image"|"video";thumbnail_url?:string|null};
const escapeHtml=(value:string)=>value.replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]||char));
export const onRequest=async({request,env,next,params}:{request:Request;env:PagesEnv;next:()=>Promise<Response>;params:Record<string,string>})=>{
  const response=await next();
  if(request.method!=="GET"||!response.ok)return response;
  const incoming=new URL(request.url),id=String(params.id||"");
  if(!/^[0-9a-f-]{36}$/i.test(id))return response;
  const staging=incoming.hostname==="vyro-staging.pages.dev"||incoming.hostname.endsWith(".vyro-staging.pages.dev");
  const api=(env.VYRO_API_ORIGIN||(staging?"https://vyro-api-staging.mahehassan69.workers.dev":"https://vyro-api.mahehassan69.workers.dev")).replace(/\/$/,"");
  try{
    const result=await fetch(api+"/v1/public/posts/"+encodeURIComponent(id),{headers:{Accept:"application/json"}});
    if(!result.ok)return response;
    const data=await result.json() as {post?:{id:string;body:string;username:string;display_name:string;media?:string|SharedMedia[]}};
    const post=data.post;if(!post)return response;
    let media:SharedMedia[]=[];try{media=Array.isArray(post.media)?post.media:JSON.parse(post.media||"[]");}catch{}
    const visual=media.find(item=>item.type==="image")||media.find(item=>item.type==="video"&&item.thumbnail_url);
    const imagePath=visual?(visual.type==="video"?visual.thumbnail_url!:"/v1/public/media/"+visual.id):"";
    const image=imagePath?new URL(imagePath,incoming.origin).toString():"";
    const title=escapeHtml((post.body||"A post by "+post.display_name).slice(0,110)+" · TiazenTalk");
    const description=escapeHtml((post.body||"See this post by @"+post.username+" on TiazenTalk.").slice(0,200));
    const canonical=escapeHtml(incoming.origin+"/post/"+id);
    const tags='<meta property="og:type" content="article"><meta property="og:site_name" content="TiazenTalk"><meta property="og:title" content="'+title+'"><meta property="og:description" content="'+description+'"><meta property="og:url" content="'+canonical+'"><meta name="twitter:card" content="'+(image?"summary_large_image":"summary")+'"><meta name="twitter:title" content="'+title+'"><meta name="twitter:description" content="'+description+'">'+(image?'<meta property="og:image" content="'+escapeHtml(image)+'"><meta name="twitter:image" content="'+escapeHtml(image)+'">':"")+'<link rel="canonical" href="'+canonical+'">';
    let html=await response.text();
    html=html.replace(/<title>[^<]*<\/title>/i,"<title>"+title+"</title>").replace("</head>",tags+"</head>");
    const headers=new Headers(response.headers);headers.delete("content-length");headers.delete("content-encoding");headers.delete("etag");headers.set("Cache-Control","public, max-age=60");
    return new Response(html,{status:response.status,statusText:response.statusText,headers});
  }catch{return response;}
};
