// Never display raw errors from fetch, RPC providers or database calls. Their
// strings can contain URLs, credentials and other sensitive details.
const safeErrors:Record<string,string>={
 'Refusing non-mainnet RPC.':'RPC connected to the wrong network. Mainnet is required.',
 'Mainnet programs unavailable.':'The configured Mainnet executable programs were not found.',
 'Mainnet program configuration mismatch.':'Core or Games configuration/registration does not match the reviewed deployment.',
 'Core banks unavailable.':'The Mainnet weekly or airdrop bank is missing or incorrectly owned.',
 'Invalid game bank':'A Mainnet game bank has an unexpected configuration.',
 'Unexpected DRIPZ token mint.':'The configured token mint is invalid.',
 'Reward configuration mismatch.':'Token reward configuration does not match.',
 'Core conversion and staking must remain paused while the token is disabled.':'Token functions must remain paused while the DRIPZ token is disabled.',
 'Mainnet programs must be fully paused for local preview.':'Local preview requires both Mainnet programs to remain paused.',
 'Production authentication unavailable':'Production database authentication is not configured.',
 'Mainnet database configuration mismatch':'The production database is unavailable or is configured for the wrong network.',
 'Startup timed out':'Mainnet verification timed out. Check that the RPC is reachable.'
};
export function startupFailureMessage(error:unknown):string{
 const message=error instanceof Error?error.message:typeof error==='string'?error:'';
 if(Object.prototype.hasOwnProperty.call(safeErrors,message))return safeErrors[message];
 if(/(?:HTTP\s*|\bstatus\s*)(401|403)\b/i.test(message))return 'RPC access denied. Check the DRIPZ RPC gateway and allowed website domains.';
 if(/(?:HTTP\s*|\bstatus\s*)429\b|\btoo many requests\b|rate limit/i.test(message))return 'RPC request limit reached. Check Gateway V3 capacity and upstream RPC credits.';
 if(/(?:HTTP\s*|\bstatus\s*)5\d\d\b/i.test(message))return 'RPC provider is temporarily unavailable. Check the RPC gateway and upstream service.';
 if(/(?:HTTP\s*|\bstatus\s*)4\d\d\b/i.test(message))return 'RPC provider rejected the request. Check the configured Mainnet endpoint.';
 if(/failed to fetch|fetch failed|networkerror|network request|load failed|cors|enotfound|econnrefused|abort/i.test(message))return 'RPC connection failed. Check the website domain allowlist, network and RPC endpoint.';
 if(/^Missing (config|gamesConfig|registration|bank|rewards) account$/.test(message))return 'A required '+message.slice(8)+ ' was not found on Mainnet.';
 if(/^Wrong owner for (config|gamesConfig|registration|bank|rewards)$/.test(message))return 'A required Mainnet account has the wrong program owner.';
 if(/discriminator|account did not deserialize|idl address|invalid account data/i.test(message))return 'The deployed account layout does not match the frontend IDL.';
 return 'Mainnet account verification failed. Check the RPC and deployed program configuration.';
}
