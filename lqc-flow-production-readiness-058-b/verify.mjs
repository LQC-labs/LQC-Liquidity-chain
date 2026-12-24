import {runSyntheticRecovery} from '../support/synthetic-recovery.mjs';

// Source review entry for a read-only mock session. No product fixture is loaded.
await runSyntheticRecovery('W5-02');
