// Isolate local transformer inference from the billing event loop.
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const root=resolve('.local-ai');
const require=createRequire(resolve(root,'package.json'));
const {env,pipeline}=await import(pathToFileURL(require.resolve('@huggingface/transformers')));
env.allowRemoteModels=false;
env.localModelPath=root+'/';
const encoder=await pipeline('feature-extraction','model',{dtype:'q8',local_files_only:true,
  session_options:{intraOpNumThreads:2,interOpNumThreads:1}});
const labels={
  sales:['How much money did we make','what are our earnings','How much revenue did the restaurant make','આજનો ધંધો કેટલો થયો','ketli kamani thai'],
  average:['What did the average customer spend per bill','એક બિલની સરેરાશ રકમ'],
  dishes:['What is our best selling food','સૌથી વધારે કઈ વાનગી વેચાઈ','kai dish sauthi vadhare chale che'],
  running:['Which orders are still open','કેટલા ઓર્ડર બાકી છે'],
  tables:['Where can new guests sit right now','કયા ટેબલ ખાલી છે'],
  stock:['What ingredients are running low','કયો માલ ખૂટવા આવ્યો છે','shu khuti gayu che'],
  delays:['Which kitchen tickets are taking too long','રસોડામાં કયો ઓર્ડર મોડો છે'],
  discounts:['How much was given in discounts','કેટલી છૂટ આપી'],
  briefing:['Give me a shift briefing','આજનો હિસાબ બતાવો'],
  other:['What is the weather','Hello how are you','pay the bill','change settings','book a table','મને જોક કહો','refund an order','tell me a recipe','show profit and expenses'],
};
const refs=Object.entries(labels).flatMap(([intent,phrases])=>phrases.map(text=>({intent,text})));
const embed=async texts=>(await encoder(texts.map(t=>'query: '+t),{pooling:'mean',normalize:true})).tolist();
const vectors=await embed(refs.map(r=>r.text));
process.on('message',async ({id,text})=>{
  try{
    const [v]=await embed([text]);
    const scores={};
    vectors.forEach((vec,i)=>{
      const {intent}=refs[i];
      scores[intent]=Math.max(scores[intent]??0,vec.reduce((s,x,j)=>s+x*v[j],0));
    });
    const [[best,score],[,second]]=Object.entries(scores).sort((a,b)=>b[1]-a[1]);
    process.send({id,intent:score>=.84 && score-second>.018?best:'other'});
  }catch{process.send({id,intent:'other'});}
});
process.on('disconnect',()=>process.exit(0));
