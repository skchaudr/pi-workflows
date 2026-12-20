src/server/acpx-executor.ts:312 -> src/server/acpx-executor.ts:469 (setMode call; interface declaration at :95): The session is put in mode `default` with `setMode`
acpx-executor.ts:128 -> src/server/acpx-executor.ts:178 (`permissionMode: "deny-all"`) and :179 (`nonInteractivePermissions: "deny"`): acpx answers every other permission request with deny
createAcpxRuntime, acpx-executor.ts:113 -> src/server/acpx-executor.ts:161 (`export async function createAcpxRuntime`): pi-workflows builds one runtime per step (`createAcpxRuntime`)
acpx-executor.ts:410 -> src/server/acpx-executor.ts:751 (return of `allow_once`/`reject_once`; `decideCall` defined at :746): `decideCall` returns only `allow_once` / `reject_once`
