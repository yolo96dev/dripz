Mainnet IDLs are intentionally absent until the actual Core and Games builds are reviewed.
Set the production public IDs in .env.local, then run:
npm run setup:mainnet -- /absolute/path/to/contract/target/idl
The script verifies the ABI and configured addresses before copying. No transaction is submitted.
