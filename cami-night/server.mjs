import express from "express";
import helmet from "helmet";
import path from "node:path";
import { fileURLToPath } from "node:url";
const app=express(),dir=path.dirname(fileURLToPath(import.meta.url));
app.use(helmet({contentSecurityPolicy:false,crossOriginEmbedderPolicy:false}));
app.use(express.json({limit:"2mb"}));
const PORT=Number(process.env.PORT)||10000;
const VPS_PROXY_URL=(process.env.VPS_PROXY_URL||"").replace(/\/+$/,"");
const VPS_PROXY_TOKEN=process.env.VPS_PROXY_TOKEN||"";
const MODEL=process.env.OLLAMA_MODEL||"qwen2.5:1.5b-instruct-q4_K_M";
function proxyHeaders(){return {"Content-Type":"application/json",...(VPS_PROXY_TOKEN?{"Authorization":"Bearer "+VPS_PROXY_TOKEN}: {})}}
app.get("/api/health",async(_req,res)=>{if(!VPS_PROXY_URL)return res.json({ok:true,ollama:false,configured:false});try{const r=await fetch(VPS_PROXY_URL+"/api/tags",{headers:proxyHeaders(),signal:AbortSignal.timeout(5000)});const d=await r.json();res.json({ok:true,ollama:r.ok,model:MODEL,models:(d.models||[]).map(m=>m.name)})}catch{res.json({ok:true,ollama:false,model:MODEL})}});
app.get("/api/models",async(_req,res)=>{if(!VPS_PROXY_URL)return res.status(503).json({error:"VPS_PROXY_URL no está configurada"});try{const r=await fetch(VPS_PROXY_URL+"/api/tags",{headers:proxyHeaders(),signal:AbortSignal.timeout(10000)});res.status(r.status).json(await r.json())}catch(e){res.status(502).json({error:"No se pudo alcanzar Ollama: "+e.message})}});
app.post("/api/chat",async(req,res)=>{if(!VPS_PROXY_URL)return res.status(503).json({error:"Falta configurar el proxy seguro hacia la VPS."});const messages=Array.isArray(req.body?.messages)?req.body.messages.slice(-24):[];if(!messages.length)return res.status(400).json({error:"La conversación está vacía."});try{const r=await fetch(VPS_PROXY_URL+"/api/chat",{method:"POST",headers:proxyHeaders(),body:JSON.stringify({model:MODEL,messages,stream:false,options:{num_ctx:2048,num_predict:420,temperature:.82,top_p:.9,repeat_penalty:1.12}}),signal:AbortSignal.timeout(180000)});const body=await r.text();res.status(r.status).type("application/json").send(body)}catch(e){res.status(502).json({error:"Falló la conexión con el motor de la VPS: "+e.message})}});
app.get("/healthz",(_req,res)=>res.json({ok:true,service:"cami-night"}));
app.use(express.static(dir,{index:"index.html",maxAge:"1h"}));
app.listen(PORT,"0.0.0.0",()=>console.log("Cami Night escuchando en "+PORT));
