# Backlog di pulizia: integrazione con i renderer

Data: 2026-11-13. Problemi trovati nell'analisi del patching del renderer e del supporto ai materiali. Ogni voce è pensata per una sessione separata.

> Nota di lavoro, non documentazione di progetto: non spostarla in `docs/` (vedi AGENTS.md). Spunta una voce quando la sua PR è unita e cancella il file quando è vuoto.

**Regole comuni:**

- Ogni sessione parte da `webgpu` aggiornato e segue la skill indicata: `/core` per gli internals, `/feature` per i cambi di API pubblica.
- L'analisi si ferma per l'approvazione.
- Prima della PR va eseguito `npm run check`, e anche `npm run test:webgpu` se la voce tocca i node renderer.
- Le voci sono indipendenti, salvo dove è indicato.

## Stato

- [x] Organizzazione dei file: tutte le patch e il bootstrap sono in `src/install/` (PR #40).
- [x] 0. Tipi accanto al codice: eliminare `src/types/`
- [ ] 1. La preparazione del draw dipende da `setupPosition`
- [ ] 2. Materiali che danno risultati sbagliati senza errore
- [ ] 3. Patch temporanee non documentate come categoria
- [x] 4. Internals di WebGLRenderer verificati solo in parte: scartata, nessun controllo di forma su WebGLRenderer (regola "niente controlli superflui" in `docs/CODE_STYLE.md`).
- [ ] 5. La variante shader classica è un numero aritmetico
- [ ] 6. Build node separato per ogni mesh (`RenderCacheKey`)

---

## 0. Tipi accanto al codice: eliminare `src/types/`

**Skill:** `/core`. È uno spostamento meccanico senza cambi di comportamento. **Configurazioni:** nessun impatto runtime.

**Contesto.** La regola è già cambiata: lo dicono `AGENTS.md` e la skill `/feature`, e ESLint non impone più la cartella. Il codice però non è ancora migrato. `src/types/` ha 23 file e la metà è sotto le 25 righe, letti da 1–3 moduli.

**Da fare.**

- Spostare ogni tipo nel modulo che lo possiede, cioè quello che lo implementa o lo produce. Chi lo usa lo importa con `import type` da lì.
- Raccogliere le forme private di three.js in `src/install/ThreeInternals.ts`: `NodeRendererInternals`, la forma di WebGLRenderer, `ClassicProgram`, le proprietà `__webgl*`, `programVariants` e `currentProgram`.
- Spostare `Augmentations.ts` dove serve.
- Aggiornare `src/index.ts`, che deve riesportare i tipi pubblici dai nuovi file.
- Togliere `src/types/**` dagli `ignores` di `eslint.config.js`.
- Aggiornare i percorsi `src/types/...` in `docs/features/*.md`.

**Fatto quando:**

- `src/types/` non esiste più;
- la dichiarazione pubblica generata (`npm run check`, check del package) è identica a prima;
- `lint:style` non segnala nuovi warning;
- tutti i test passano.

## 1. La preparazione del draw dipende da `setupPosition`

**Skill:** `/core`. **Configurazioni:** WebGPU nativo e fallback WebGL2.

**Problema.** `OnObjectUpdate(updateInstance)` viene registrato solo dentro la patch di `NodeMaterial.prototype.setupPosition` (`src/install/node/SetupPosition.ts`). Un `NodeMaterial` custom che fa override di `setupPosition` senza chiamare `super` perde tre cose, senza nessun errore:

- l'istanziamento;
- la selezione (il count resta quello vecchio);
- gli upload (i buffer non vengono caricati).

**Vincolo da rispettare.** L'update deve restare il primo object update del grafo, prima dei nodi di morph, skinning e istanza, perché gli uniform per oggetto (per esempio il flag della posa catturata dello skinning) leggono lo stato che la selezione prepara. Vedi ARCHITECTURE §4, paragrafo "Node renderers run selection…".

**Da fare.**

- Verificare su three 0.187 (`node_modules/three/src/nodes`, `NodeBuilder`, `NodeMaterial.setup`) un punto di registrazione che un materiale custom non possa saltare e che conservi l'ordine. Candidati: la patch `setupObserver` o un wrapper di `NodeMaterial.setup`.
- Separare la registrazione dell'update dall'applicazione della trasformazione d'istanza.

**Fatto quando:**

- un `NodeMaterial` con `setupPosition` sovrascritto senza `super` disegna con count e buffer aggiornati, oppure fallisce con un errore esplicito;
- c'è un test di regressione su WebGPU e sul fallback.

## 2. Materiali che danno risultati sbagliati senza errore

**Skill:** `/feature`: cambia il comportamento pubblico e serve accordo prima. **Configurazioni:** tutte.

**Casi:**

- **`RawShaderMaterial` su WebGLRenderer.** `DrawScope` lo salta (`src/renderers/webgl/DrawScope.ts`, controllo `isRawShaderMaterial`), quindi tutte le istanze finiscono nella stessa posizione. Se lo shader dichiara `instanceMatrix`, legge il segnaposto vuoto.
- **`ShaderMaterial` che non usa né i chunk standard né `instanceMatrix`:** nessun istanziamento.
- **Node renderer, `vertexNode` che non passa da `positionLocal`:** nessun istanziamento.

**Da decidere in analisi:**

- errore esplicito, warning una tantum o supporto documentato, per ciascun caso;
- come rilevare il caso senza costi per draw.

Tieni presente che in futuro gli shader custom useranno i chunk della libreria.

**Fatto quando:** ogni caso ha un comportamento documentato in `docs/features/` e un test reale per ciascuna configurazione.

## 3. Patch temporanee non documentate come categoria

**Skill:** `/core`, solo documentazione, salvo incoerenze trovate.

**Problema.** Esistono due meccanismi:

- le patch registrate (`src/install/MethodPatcher.ts`), installate una volta e ripristinate all'uninstall: sono documentate in ARCHITECTURE "Method patching";
- gli scambi temporanei per draw o per build, che non hanno un nome comune e seguono regole proprie:
  - `DrawScope.open/close` sostituisce `renderer.properties.get`, `material.onBeforeCompile` e `material.customProgramCacheKey`;
  - `SetupPosition` e `SetupDiffuseColor` cambiano `positionNode`, `opacityNode`, `vertexColors`, `displacementMap` e `geometry.morphAttributes`, e li ripristinano in `finally`.

**Da fare.**

- Dare un nome alla seconda categoria e documentarne il contratto in ARCHITECTURE: durata, ripristino garantito, rientranza e render annidati.
- Correggere `docs/ARCHITECTURE.md`, che in "Method patching" cita ancora `patch/webgpu-renderer/` invece di `src/install/node/`.

**Fatto quando:** ARCHITECTURE descrive le due categorie e ogni scambio temporaneo rispetta il contratto scritto.

## 4. Internals di WebGLRenderer verificati solo in parte

**Scartata.** Il refactoring di `src/install/` ha rimosso `assertWebGLRendererShape`: l'API pubblica di WebGLRenderer non si verifica, e aggiungere controlli sugli internals elencati sotto contraddice la regola sui controlli superflui.

**Skill:** `/core`. **Configurazione:** WebGLRenderer.

**Problema.** `assertWebGLRendererShape` (`src/install/Installation.ts`) controlla solo `properties.get`, `info.render.frame` e `capabilities.maxTextureSize`. `DrawScope` e gli upload usano anche altre forme private di three.js, che oggi falliscono a runtime e non all'installazione:

- `programs`;
- `programVariants`;
- `currentProgram`;
- `getUniforms().map[].cache[0]`;
- `__webglTexture`.

I node renderer invece fanno già fallire l'installazione se la forma non è supportata.

**Da fare.**

- Stabilire quali di queste forme si possono verificare al bootstrap. Molte esistono solo dopo il primo draw: per quelle serve un controllo una tantum al primo uso, oppure accettare il limite e documentarlo.
- I tipi vanno in `src/install/ThreeInternals.ts`.

**Fatto quando:** una forma non supportata produce un errore `Unsupported three.js … integration.` prima di un render sbagliato, ed è coperta da un test.

## 5. La variante shader classica è un numero aritmetico

**Skill:** `/core`, refactor senza cambi di comportamento. **Configurazione:** WebGLRenderer.

**Problema.** In `DrawScope` tre informazioni sono impacchettate in un unico numero:

- i colori;
- i texel di morph, fino a 65536;
- i flag di skin.

`getVariantKey` e `getSkinKey` le decodificano. La struttura è sparsa in più punti e difficile da leggere.

**Da fare.**

- Raccogliere layout, codifica e chiave della variante in un modulo unico e leggibile.
- Mantenere la variante come numero o chiave stabile senza allocazioni per draw.

**Fatto quando:**

- le chiavi di programma prodotte sono identiche a prima, verificato da un test;
- `lint:style` non segnala nuovi warning;
- un benchmark prima/dopo sul percorso di draw classico non mostra rallentamenti, perché è un percorso caldo.

## 6. Build node separato per ogni mesh (`RenderCacheKey`)

**Skill:** `/core`. Da valutare con una misura prima di cambiare qualcosa. **Configurazioni:** WebGPU nativo e fallback WebGL2.

**Problema.** `src/install/node/RenderCacheKey.ts` aggiunge l'identità della mesh a `NodeManager.getForRenderCacheKey`. Ogni `InstancedMesh2`, comprese le mesh dei livelli LOD, ha quindi uno stato del node builder separato anche quando materiale e geometria sono gli stessi. Questo costa tempo di compilazione e memoria con molte mesh.

**Da fare.**

- Capire quali stati per mesh rendono necessaria la separazione, per esempio i resource node o gli uniform di oggetto.
- Misurare il costo di build con N mesh e N livelli LOD.

Solo se c'è un margine reale, proporre una chiave condivisa sicura.

**Fatto quando:** c'è una misura documentata nella PR. Se la chiave cambia, i test di rendering con più mesh che condividono il materiale passano su entrambi i backend.
