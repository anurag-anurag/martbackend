export const reportFailure=operation=>error=>{
  console.error(JSON.stringify({operation,error:error?.name||'Error'}));
};
