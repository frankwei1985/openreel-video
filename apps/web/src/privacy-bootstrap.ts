/**
 * Privacy bootstrap: this must stay the first import of `main.tsx`.
 *
 * ESM evaluates imported modules in declaration order, so this module runs before any store or
 * database module's top-level code. It flips core's persistence master switch (core cannot read
 * the web privacy flag itself) and hands core the counter that records the writes it refuses.
 */
import {
  setBlockedWriteReporter,
  setPersistenceDisabled,
} from "@openreel/core/storage/persistence-gate";
import { isPrivacyMode, recordBlockedWrite } from "./services/privacy-mode";

setPersistenceDisabled(isPrivacyMode());
setBlockedWriteReporter(recordBlockedWrite);
