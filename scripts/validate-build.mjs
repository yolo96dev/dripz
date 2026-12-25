import {
  env,
  value,
  fullConfig,
  publicReadConfig,
  installedIdls,
  validatePublicEnv
} from './mainnet-config.mjs';

try {
  const e = env();

  validatePublicEnv(e);

  const network = value(e, 'VITE_SOLANA_NETWORK');

  if (network && !['mainnet', 'mainnet-beta'].includes(network)) {
    throw Error('Mainnet build cannot target another network.');
  }

  const transactions =
    value(e, 'VITE_DRIPZ_MAINNET_TRANSACTIONS') === '1';

  const dailyCases =
    value(e, 'VITE_DRIPZ_DAILY_CASE_ENABLED') === '1';

  const referrals =
    value(e, 'VITE_DRIPZ_REFERRALS_ENABLED') === 'true';

  const token =
    value(e, 'VITE_DRIPZ_TOKEN_ENABLED') === '1';

  const publicSite =
    value(e, 'VITE_DRIPZ_PUBLIC_SITE') === '1';

  if (transactions || dailyCases || referrals || token) {
    const c = fullConfig(e);
    installedIdls(c);

    console.log('DRIPZ Mainnet configuration and ABI passed.');
  } else if (publicSite) {
    const c = publicReadConfig(e);
    installedIdls(c);

    console.log('DRIPZ Mainnet read-only configuration passed.');
  } else {
    console.log('DRIPZ Mainnet preview build.');
  }

  console.log('Mainnet feature configuration:');
  console.log('  Wallet transactions:', transactions ? 'ENABLED' : 'DISABLED');
  console.log('  Daily cases:', dailyCases ? 'ENABLED' : 'DISABLED');
  console.log('  Referrals:', referrals ? 'ENABLED' : 'DISABLED');
  console.log('  Token:', token ? 'ENABLED' : 'DISABLED');

} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
