import {BadRequestException,ServiceUnavailableException} from '@nestjs/common';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';

const run=promisify(execFile);
let scanning=false;
export async function scanDocument(bytes:Buffer){
  const pdf=bytes.subarray(0,5).toString()==='%PDF-';
  if(bytes.length>8*1024*1024 || (!pdf && !['89504e470d0a1a0a','ffd8ff'].some(sig=>bytes.subarray(0,8).toString('hex').startsWith(sig))))
    throw new BadRequestException('Choose a PDF, PNG or JPEG up to 8 MB.');
  if(scanning)throw new ServiceUnavailableException('Another scan is running. Try again shortly.');
  scanning=true;
  let dir:string|undefined;
  try{
    dir=await mkdtemp(join(tmpdir(),'resto-scan-'));
    const file=join(dir,'input');
    await writeFile(file,bytes,{mode:0o600});
    const root=resolve('.local-ai/ocr/usr');
    const tool=async(command:string,...args:string[])=>(await run('/usr/bin/prlimit',
      ['--as=805306368','--fsize=16777216','--cpu=15','--',command,...args],
      {cwd:dir,timeout:20000,maxBuffer:512000,encoding:'utf8',env:{PATH:'/usr/bin',LANG:'C.UTF-8',OMP_THREAD_LIMIT:'2',
        LD_LIBRARY_PATH:join(root,'lib/x86_64-linux-gnu'),TESSDATA_PREFIX:join(root,'share/tesseract-ocr/5/tessdata')}})).stdout.trim();
    const pages=pdf?Number(/Pages:\s+(\d+)/.exec(await tool('/usr/bin/pdfinfo',file))?.[1]):1;
    if(!pages||pages>5)throw new BadRequestException('Choose a readable document of up to 5 pages.');
    const output:string[]=[];
    for(let page=1;page<=pages;page++){
      const range=['-f',String(page),'-l',String(page)];
      let text=pdf?await tool('/usr/bin/pdftotext',...range,'-layout',file,'-'):'';
      if(!text){
        if(pdf)await tool('/usr/bin/pdftoppm',...range,'-scale-to','2000','-singlefile','-png',file,'page');
        text=await tool(join(root,'bin/tesseract'),pdf?'page.png':file,'stdout','-l','eng+guj');
      }
      output.push(text);
    }
    const text=output.join('\n\n').trim();
    if(!text)throw new BadRequestException('No readable text. Try a sharper photo.');
    return {intent:'scan',answer:'Extracted text · verify amounts before use. Nothing saved to POS.\n\n'+text.slice(0,12000)+(text.length>12000?'\n[Text truncated]':'')};
  }catch(e){
    if(e instanceof BadRequestException)throw e;
    throw new BadRequestException('Unable to read this file. Try a smaller, unlocked PDF or a clear image.');
  }finally{
    scanning=false;
    if(dir)await rm(dir,{recursive:true,force:true});
  }
}
