/// <reference lib="deno.ns" />

import postgres from "npm:postgres@3.4.9";
import { cases } from "./matrix.ts";
import { runCase } from "./run.ts";

const batchSize = 4;
Deno.serve(async request => {
  if (Deno.env.get("SUPABASE_URL") !== "https://vaaykmqshkuunewjrxuy.supabase.co" ||
      request.headers.get("x-qa-token") !== "QA_TOKEN_PLACEHOLDER")
    return new Response(null,{status:403});
  const offset=Number(new URL(request.url).searchParams.get("offset"));
  if (!Number.isSafeInteger(offset) || offset<0 || offset>=cases.length)
    return new Response(null,{status:400});
  const sql=postgres(Deno.env.get("SUPABASE_DB_URL")!,{prepare:false,max:1,connect_timeout:8});
  const results=[];
  try{
    for(const testCase of cases.slice(offset,offset+batchSize)){
      const rollback=new Error("rollback fixture");
      try{await sql.begin(async tx=>{await runCase(sql,tx,testCase);throw rollback;});}
      catch(error){
        results.push({id:testCase.id,pass:error===rollback,...(error===rollback?{}:{error:String(error)})});
      }
    }
  }finally{await sql.end({timeout:1});}
  return Response.json({count:cases.length,batchSize,results});
});
