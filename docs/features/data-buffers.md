# Data buffers and partial updates

Status: implemented on every backend (`src/core/InstanceBuffer.ts`, storage and texture adapters, `StorageUploads`, `GLTextureUploads`, `GLScatter`). Storage and synchronization contracts are in [ARCHITECTURE](../ARCHITECTURE.md#4-storage-strategies).

## Public buffers

- Read-only getters expose each per-ID data channel as an `InstanceDataBuffer`: `matricesBuffer` (always present), `colorsBuffer`, `bonesBuffer`, `morphBuffer` and `uniformsBuffer` (`null` until the first `setColorAt`/`setOpacityAt`, `initSkeleton`, `setMorphAt` and `initUniformsPerInstance`).
- `InstanceDataBuffer` exposes only the update setting `partialUpdate`: arrays, versions, the changed IDs and GPU resources stay internal. The draw-index buffer is not exposed.
- LOD levels return their owner's buffers, so the setting is shared by every level.

## Settings

`partialUpdate` (boolean, default `true`, as legacy `SquareDataTexture.partialUpdate`) is per buffer, writable at any time and applies on every backend:

- `true`: every write lists the instance ID and widens the changed range. At the next draw the changed instances are uploaded as one range from the lowest to the highest changed ID, unless scattering them costs less (sparse changes): then their current values are packed and scattered into the GPU resource in one upload and one GPU pass (a compute dispatch on WebGPU, a point draw on WebGL). Once a scatter of the changed instances would cost as much as uploading the whole buffer (see [Costs](#costs)) later writes only widen the range: many changes upload their range, never more. Buffers that cost less to upload than one scatter are never listed or scattered. Scattered values are bit-exact, including infinities, NaN, negative zero and denormals.
- `false`: any change uploads the whole buffer once per draw; writes only increment the version, with no per-write tracking. For channels where most instances change between draws.
- Enabling `partialUpdate` uploads the whole buffer once if changes are pending; with nothing pending it uploads nothing.
- With either setting, unchanged data never uploads or reallocates, growth uploads the new resource in full, and the previous-frame matrices follow the setting of `matricesBuffer`.
- On WebGL (classic and the WebGPU fallback) scattering needs `EXT_color_buffer_float` (available on almost every WebGL2 device). Without it the first scatter logs one warning and scatters upload the changed range instead. A scatter whose records need more texels than the staging texture holds (1024 × `MAX_TEXTURE_SIZE`) also uploads the changed range, without a warning.

## Costs

Costs are counted in uploaded range elements. A scatter of `n` instances costs `n * (a * itemSize + b)` elements (each value is packed into its record, uploaded and written by the GPU pass, plus the record itself) and a fixed cost for the GPU pass and its submission: `a = 4`, `b = 24` and 16384 elements (64 KiB) on native WebGPU; `a = 2`, `b = 8` and 131072 elements (512 KiB) on WebGL and the fallback. A range from the lowest to the highest changed ID is used whenever its elements cost no more than the scatter, so contiguous and clustered changes, and every change within a small span, upload one span; sparse or random changes over larger spans are scattered. A scatter costs less than the whole buffer only below `(length - fixed) / (a * itemSize + b)` changed instances, where `length` is the buffer length in elements: on large buffers about 17% of matrices (12 values) and 10% of colors on WebGPU, 38% and 25% on WebGL. Buffers whose array holds at most the fixed cost in elements (up to 1365 matrices or 4096 colors on WebGPU, about 10900 matrices or 32768 colors on WebGL depending on the texture padding) always upload ranges. The whole buffer is a range too, so a range never uploads more than a full upload; on Chromium it can still take longer (see [Large ranges on Chromium](#large-ranges-on-chromium)).

## Large ranges on Chromium

Chromium copies `queue.writeBuffer` data below 4 MiB synchronously on the calling thread, at a higher cost per byte, and returns at once from larger writes, which it copies in parallel (observed in Chromium 153 and 156). On native WebGPU in Chromium a changed range just below 4 MiB can therefore cost more CPU and frame time than uploading a whole buffer of 4 MiB or more, although it uploads less data: for example 43691 to 87381 changed matrices close together in a buffer of 87382 matrices or more. Scatter records are written the same way.

The library does not work around this behavior: widening such ranges to 4 MiB would upload more data in browsers whose writes are all synchronous. When most frames change a span of that size, `partialUpdate = false` on that buffer can be faster on Chromium; measure on the target browsers first. WebGL (classic and the fallback) uploads textures and is not affected.

## Differences from legacy

Legacy `SquareDataTexture.partialUpdate` (default `true`) uploaded changed texture rows and `maxUpdateCalls` belonged to public textures. The rewrite keeps the same `partialUpdate` setting on renderer-independent buffers and scatters the changed instances instead of uploading rows; there is no call limit, since a scatter is always one upload and one GPU pass.

## Tests

- CPU without a renderer (`tests/unit/instance-changes.test.ts`): `InstanceChanges` listing, list limit (including buffers below the fixed cost), range, scatter cost (per value, per record and fixed, ties), packing, record growth, range marks, clearing and resize.
- CPU (`tests/unit/partial-update.test.ts`): the change list and range (records, rewrites of listed IDs, clearing on upload, the list limit widening only the range, `markAllDirty`, resize, empty buffers), `partialUpdate` switches with pending changes, the choice between range and scatter, storage and texture adapters calling their strategies, previous-frame matrices mirroring every source upload and uploading it at the next frame, pending IDs as runs, resize, public getters and LOD sharing.
- Real renderers: scatter and full uploads on classic WebGL and the fallback, read back pixel by pixel with special float values, GL state restored around the scatter, nested renders and uninstall/reinstall (`texture-scatter`); consecutive classic meshes sharing a material (`classic-webgl`); previous-matrix transfers and velocities on the fallback and native WebGPU (`renderers`, `webgpu`); native WebGPU scatters and ranges read back from the GPU buffer, below and above the list limit, and scatters of every item size in use (1, 4, 8, 12, 16, 24, 52 and 780 floats, one pipeline each) in one renderer (`buffer-upload-webgpu`).
- Benchmarks: `BENCH_SUITE=data-uploads` with `BENCH_PARTIAL_UPDATE` (CPU marking and preparation) and `uploads.ts` (uploads by dirty pattern on WebGL, the fallback and native WebGPU) ([benchmarks](../../benchmarks/README.md)).
