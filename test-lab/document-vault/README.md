# Document Vault

A lab target for path traversal (DV_D01) and XML entity expansion (DV_D02), each with a corrected
twin beside it as a control. `target.json` was written before the application.

    node test-lab/document-vault/server.js          # port 4970
    VAULT_LOG=1 node test-lab/document-vault/server.js   # logs every request
    node test-lab/run-target.mjs document-vault --destructive

Measured 2026-12-23: 2 of 2 after defects 247, 248 and 249. Not a blind target: the checks it
exercises were written by the same hand. Deliberately vulnerable; listens on loopback only.
