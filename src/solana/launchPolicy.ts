// XP accounting is not a token action. Token-specific operations require a
// separate explicit opt-in; disabled deployments have no dependency on a mint.
export const tokenFeatureEnabled=(requested:unknown,localPreview=false)=>!localPreview&&requested==='1';
export const tokenFeaturesPaused=(mask:unknown)=>typeof mask==='number'&&Number.isInteger(mask)&&mask>=0&&mask<=31&&(mask&24)===24;
