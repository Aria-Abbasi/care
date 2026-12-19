export async function register() {
  if(process.env.NEXT_RUNTIME==="nodejs" && process.env.NEXT_PHASE!=="phase-production-build"){
    const {cleanup}=await import("./lib/backups");
    const sweep=()=>void cleanup().catch(()=>console.error("Backup expiration check failed"));
    sweep();
    setInterval(sweep,30*60000).unref();
  }
}
