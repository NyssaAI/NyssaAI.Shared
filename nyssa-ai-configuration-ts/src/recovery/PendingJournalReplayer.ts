// Responsibility: Replay interrupted move and write journals against namespace documents and vault providers.
// Public interface:
// `-- PendingJournalReplayer
//     `-- replayPendingJournalsIfPresent(journalManager, doc, docPath, vaultProviders, invokeWriteInterceptor, namespace, signal, expectedOperationId)

import { ok, fail, type Result } from "@nyssa-ai/result";
import type { ConfigurationDocumentLocalFile } from "../values/ConfigurationDocumentLocalFile.js";
import type { IVaultProvider } from "../vault/IVaultProvider.js";
import { PendingJournalManager } from "./PendingJournalManager.js";

/**
 * PendingJournalReplayer reconciles leftover move/write recovery journals before operations read or mutate a document.
 */
export class PendingJournalReplayer {
  public static async replayPendingJournalsIfPresent(
    journalManager: PendingJournalManager,
    doc: ConfigurationDocumentLocalFile,
    docPath: string,
    vaultProviders: ReadonlyMap<string, IVaultProvider>,
    invokeWriteInterceptor: (namespace: string) => Result<void>,
    namespace: string,
    signal?: AbortSignal,
    expectedOperationId?: string
  ): Promise<Result<void>> {
    signal?.throwIfAborted();

    if (journalManager.hasMoveJournal(namespace)) {
      const moveRead = journalManager.readMoveJournal(namespace);
      if (!moveRead.ok) return moveRead;
      const moveRecord = moveRead.value;
      if (moveRecord) {
        const vault = vaultProviders.get(moveRecord.sourceProvider);
        if (vault) {
          const delRes = await vault.deleteSecret(moveRecord.sourceSecretName, signal);
          if (!delRes.ok) return delRes;
        }
        journalManager.deleteMoveJournal(namespace);
      }
    }

    if (!journalManager.hasWriteJournal(namespace)) return ok(undefined);

    return doc.modify(async (current) => {
      const journalRead = journalManager.readWriteJournal(namespace);
      if (!journalRead.ok) return journalRead;
      const journal = journalRead.value;
      if (!journal) return ok(current);

      if (expectedOperationId !== undefined && journal.operationId !== expectedOperationId) {
        return fail(
          `Pending journal operationId '${journal.operationId}' does not match recovery handle '${expectedOperationId}'.`,
          "Conflict"
        );
      }

      const currentSha256 = PendingJournalManager.computeDocumentSha256(docPath);

      if (currentSha256 === journal.plannedNewSha256) {
        for (const vw of journal.vaultWrites) {
          const vault = vaultProviders.get(vw.provider);
          if (!vault) return fail(`Configuration provider '${vw.provider}' is not registered.`, "Validation");
          const setRes = await vault.setSecret(vw.secretName, vw.value, signal);
          if (!setRes.ok) return setRes;
        }
        journalManager.deleteWriteJournal(namespace);
        return ok(current);
      }

      if (currentSha256 !== journal.expectedExistingSha256) {
        return fail(
          `Configuration in namespace '${namespace}' changed after the interrupted operation started. Recovery stopped to prevent overwriting concurrent changes.`,
          "Conflict"
        );
      }

      if (journal.stage === "vault") {
        for (const vw of journal.vaultWrites) {
          signal?.throwIfAborted();
          const vault = vaultProviders.get(vw.provider);
          if (!vault) return fail(`Configuration provider '${vw.provider}' is not registered.`, "Validation");
          const setRes = await vault.setSecret(vw.secretName, vw.value, signal);
          if (!setRes.ok) return setRes;
        }
        journalManager.updateWriteJournalStage(namespace, "local");
      }

      const interceptRes = invokeWriteInterceptor(namespace);
      if (!interceptRes.ok) return interceptRes;

      journalManager.deleteWriteJournal(namespace);
      return ok(journal.plannedDocument);
    }, signal);
  }
}
