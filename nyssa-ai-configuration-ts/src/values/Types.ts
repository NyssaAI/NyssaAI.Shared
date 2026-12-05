// Responsibility: Define shared value-layer contracts and broker IPC wire DTOs.
// Public interface:
// +-- BrokerIpcEntryMetadata
// |   +-- isSecret
// |   +-- key
// |   +-- provider
// |   `-- reauthRequired
// +-- BrokerIpcError
// |   +-- category
// |   +-- recoveryHandle
// |   +-- technicalMessage
// |   `-- userMessage
// +-- BrokerIpcMove
// |   +-- from
// |   +-- recoveryHandle
// |   +-- sourceWithdrawn
// |   `-- to
// +-- BrokerIpcRecovery
// |   +-- recoveryHandle
// |   `-- status
// +-- BrokerIpcRemoval
// |   `-- remoteValueRemains
// +-- BrokerIpcRequest
// |   +-- application
// |   +-- json
// |   +-- key
// |   +-- mode
// |   +-- namespace
// |   +-- operation
// |   +-- provider
// |   +-- recoveryHandle
// |   `-- value
// `-- BrokerIpcResponse
//     +-- error
//     +-- json
//     +-- keys
//     +-- metadata
//     +-- move
//     +-- ok
//     +-- recovery
//     +-- removal
//     `-- value

/** Wire request payload sent to the host-local configuration broker under `mode: "config"`. */
export interface BrokerIpcRequest {
  readonly mode: "config";
  readonly operation: string;
  readonly application: string;
  readonly namespace: string;
  readonly key?: string | undefined;
  readonly value?: string | undefined;
  readonly provider?: string | null | undefined;
  readonly json?: boolean | undefined;
  readonly recoveryHandle?: string | undefined;
}

/** Structured error payload returned by the configuration broker on failure. */
export interface BrokerIpcError {
  readonly category?: string | undefined;
  readonly userMessage?: string | undefined;
  readonly technicalMessage?: string | undefined;
  readonly recoveryHandle?: string | undefined;
}

/** Entry metadata payload returned by broker `listMetadata`. */
export interface BrokerIpcEntryMetadata {
  readonly key?: string | undefined;
  readonly provider?: string | undefined;
  readonly isSecret?: boolean | undefined;
  readonly reauthRequired?: boolean | undefined;
}

/** Removal outcome payload returned by broker `remove`. */
export interface BrokerIpcRemoval {
  readonly remoteValueRemains?: boolean | undefined;
}

/** Move outcome payload returned by broker `move`. */
export interface BrokerIpcMove {
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly sourceWithdrawn?: boolean | undefined;
  readonly recoveryHandle?: string | undefined;
}

/** Recovery outcome payload returned by broker `recover`. */
export interface BrokerIpcRecovery {
  readonly status?: string | undefined;
  readonly recoveryHandle?: string | undefined;
}

/** Wire response payload returned by the host-local configuration broker. */
export interface BrokerIpcResponse {
  readonly ok: boolean;
  readonly value?: unknown;
  readonly json?: boolean | undefined;
  readonly keys?: readonly string[] | undefined;
  readonly metadata?: readonly BrokerIpcEntryMetadata[] | undefined;
  readonly removal?: BrokerIpcRemoval | undefined;
  readonly move?: BrokerIpcMove | undefined;
  readonly recovery?: BrokerIpcRecovery | undefined;
  readonly error?: BrokerIpcError | undefined;
}
