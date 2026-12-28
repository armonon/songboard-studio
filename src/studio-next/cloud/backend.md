# The one interface a provider implements

`fakeBackend.js` is the only implementation. All calls are asynchronous and may fail at any
moment, before or after the server has acted.

| Call                                             | Must hold                                                                                                                                                                                                |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `missing(hashes)`                                | the ones not stored for this account                                                                                                                                                                     |
| `put(hash, bytes)`                               | stores only if SHA-256 of the bytes is the hash; storing twice is fine                                                                                                                                   |
| `get(hash)`                                      | the bytes                                                                                                                                                                                                |
| `head(id)`, `heads()`                            | `{ id, rev, manifest, name, device, savedAt }`; `manifest` is a hash                                                                                                                                     |
| `swap(id, expected, { manifest, name, device })` | **atomic**: writes only if the head's `rev` is still `expected` (null: there is none), and only if the manifest and everything it names are stored. A new `rev` is never one used before. `{ ok, head }` |
| `remove(id)`                                     | the project and whatever no other project uses                                                                                                                                                           |
| `erase()`                                        | everything of the account                                                                                                                                                                                |

Everything but the head is immutable and named by its content, so a cut connection leaves
either the old head or the new one, each complete. An upload resumes because `missing` leaves
out what arrived. The piece that resumes is one chunk (1 MiB at most).
