'use strict';

const { spawnSync } = require('node:child_process');

/**
 * electron-builder afterSign hook for castLabs EVS VMP signing.
 * - Linux: Widevine CDM does not use VMP; no signing step needed.
 * - Windows: Runs `castlabs_evs.vmp sign-pkg` AFTER Authenticode signing when
 *   EVS credentials (EVS_ACCOUNT_NAME & EVS_PASSWORD) are configured.
 */
module.exports = async function afterSign(context) {
  if (context.electronPlatformName !== 'win32') return;

  const account = process.env.EVS_ACCOUNT_NAME;
  const password = process.env.EVS_PASSWD || process.env.EVS_PASSWORD;
  if (!account || !password) {
    console.info(
      '[widevine] EVS_ACCOUNT_NAME/EVS_PASSWD not set; skipping production Windows VMP signing ' +
      '(build retains castLabs development VMP signature).'
    );
    return;
  }

  const python = process.env.NYX_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const appOutDir = context.appOutDir;
  console.info(`[widevine] Signing Windows package with castLabs EVS VMP (${appOutDir})...`);

  const res = spawnSync(
    python,
    [
      '-m', 'castlabs_evs.vmp', '--no-ask', 'sign-pkg',
      '--name-hint', 'Nyx Browser',
      appOutDir,
    ],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        EVS_NO_ASK: '1',
        EVS_ACCOUNT_NAME: account,
        EVS_PASSWD: password,
      },
    }
  );

  if (res.error) {
    throw new Error(`Failed to invoke castlabs-evs (${python}): ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(`castlabs-evs VMP signing failed with exit code ${res.status}`);
  }
  console.info('[widevine] Windows VMP signing completed.');
};
