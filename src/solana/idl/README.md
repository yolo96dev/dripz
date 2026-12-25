These are the actual generated Mainnet Core and Games IDLs supplied for the candidate build.
The addresses are public program IDs, not proof of deployment.
The Games interface includes referral accounts regardless of the UI referral setting.
For a later reviewed rebuild, set the production public IDs in .env.local and run:
npm run setup:mainnet -- /absolute/path/to/contract/target/idl
The script checks the exact ABI and configured addresses before copying. No transaction is submitted.
