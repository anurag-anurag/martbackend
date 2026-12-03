import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const execute=promisify(execFile);

export class ImageTo3DService {
  constructor(executable,args,timeout) {
    this.executable=executable;
    this.args=args;
    this.timeout=timeout;
  }
  async generate({inputs,output,cwd,signal}) {
    // Configuration is local operator input. Product data only travels as separate filename arguments.
    const environment={...process.env};
    delete environment.JWT_SECRET;
    delete environment.MONGODB_URI;
    await execute(this.executable,[...this.args,...inputs.flatMap(input=>['--input',input]),'--output',output],{
      cwd,shell:false,windowsHide:true,signal,timeout:this.timeout,maxBuffer:1024*1024,
      env:{...environment,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1'},
    });
  }
}
export function configuredEngine(config) {
  if(!config.IMAGE_TO_3D_EXECUTABLE)return null;
  const exec=config.IMAGE_TO_3D_EXECUTABLE;
  if(!path.isAbsolute(exec))throw new Error('IMAGE_TO_3D_EXECUTABLE must be an absolute path.');
  let args;
  try {args=JSON.parse(config.IMAGE_TO_3D_ARGS);}catch{throw new Error('IMAGE_TO_3D_ARGS must be a JSON array.');}
  if(!Array.isArray(args)||args.some(value=>typeof value!=='string'))throw new Error('IMAGE_TO_3D_ARGS must contain strings only.');
  return new ImageTo3DService(exec,args,config.IMAGE_TO_3D_TIMEOUT_MS);
}
