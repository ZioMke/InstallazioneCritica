# AUDIO INSTALLATION CONTROLLER

Web app (PWA) per controllare dallo smartphone un'installazione audio a tre pannelli.
Ogni pannello ha la sua traccia. Il passaggio tra due tracce avviene con un crossfade (2 s di default) e lo STOP generale ferma tutto con una dissolvenza.
Non servono server applicativi, account o database: l'audio è riprodotto sul telefono.

---

## 1. Struttura del progetto

```
audio-controller/
├── index.html            interfaccia (schermata iniziale, controller, impostazioni)
├── style.css             stile (colori dei pannelli, layout verticale per smartphone)
├── app.js                motore audio (Web Audio API), caricamento file, IndexedDB, wake lock
├── manifest.json         manifest PWA (installazione su schermata Home)
├── service-worker.js     funzionamento offline dopo la prima apertura
├── README.md             questo file
└── assets/
    ├── audio/
    │   ├── pannello1.mp3     audio di prova (era "primo.mp3.mpeg")
    │   ├── pannello2.mp3     audio di prova (era "secondo.mp3.mpeg")
    │   └── pannello3.mp3     audio di prova (era "3.mp3.mpeg")
    └── icons/                icone dell'app
```

**File audio forniti:** sono normali MP3 (MPEG-1 Layer III, 192 kbps, 44,1 kHz, stereo).
Avevano la doppia estensione `.mp3.mpeg`: li ho solo **rinominati** in `.mp3`, senza convertirli né modificarli (il contenuto è identico byte per byte).
Durate: 1:00, 0:40, 0:27.

Colori dei pulsanti (modificabili in `style.css`, in cima al file):

| Pannello | Colore | Codice |
|---|---|---|
| 1 | azzurro fiume / acqua limpida | `#3EA9D3` |
| 2 | azzurro sporco | `#7E98A6` |
| 3 | grigio acqua sporchissima | `#5B635C` |

---

## 2. Come inserire gli audio definitivi

Ci sono due modi, e si possono usare insieme.

### A. Sostituire i file nel progetto (consigliato per la versione finale)
1. Sostituisci `assets/audio/pannello1.mp3`, `pannello2.mp3` e `pannello3.mp3` con i file definitivi, **mantenendo gli stessi nomi**.
   (In alternativa puoi cambiare i percorsi e i nomi visualizzati in cima ad `app.js`, nell'oggetto `CONFIG.tracks`.)
2. Aggiorna anche il nome mostrato a schermo in `CONFIG.tracks` (ad es. `name: 'Acqua limpida'`).
3. In `service-worker.js` aumenta `CACHE_VERSION` (ad es. da `aic-v1.0.0` a `aic-v1.0.1`) e se cambi i nomi dei file aggiorna anche la lista `PRECACHE`.
4. Ripubblica la cartella.

### B. Caricarli direttamente dal telefono
1. Apri l'app, tocca l'ingranaggio ⚙ in alto a destra → **File audio**.
2. Tocca **CARICA AUDIO PANNELLO 1/2/3** e scegli il file dalla memoria del telefono.
3. Il file viene **decodificato e verificato** prima di sostituire quello attuale. Se non è riproducibile, viene mostrato un errore e l'audio precedente resta in uso.
4. Se la traccia è in riproduzione, l'app chiede conferma prima di sfumarla e sostituirla.
5. I file caricati restano **salvati sul telefono** (IndexedDB) anche chiudendo l'app.
   **RIPRISTINA AUDIO PREDEFINITO** torna al file incluso nel progetto.

> Nota: un file caricato dal telefono ha la precedenza sul file del progetto per quel pannello.
> Se aggiorni i file sul server e non li vedi, usa "Ripristina audio predefinito".

Formati: MP3, WAV, M4A e AAC funzionano su Chrome Android e Safari iOS recenti.
OGG, Opus e FLAC vengono accettati **solo se** il browser riesce davvero a decodificarli (la verifica non si basa sull'estensione).

---

## 3. Avvio in locale (sul computer)

Serve solo un server web statico. Con Python (già presente su Mac/Linux):

```bash
cd audio-controller
python3 -m http.server 8000
```

Poi apri `http://localhost:8000` in Chrome.
Non aprire `index.html` con doppio clic (`file://`): il caricamento degli audio e il service worker non funzionerebbero.

### Provarlo sul telefono prima di pubblicarlo
- **Metodo semplice:** telefono e computer sulla stessa Wi-Fi, apri `http://IP-DEL-COMPUTER:8000` sul telefono.
  L'audio funziona, ma con `http://` il browser disattiva service worker, installazione PWA e "schermo sempre acceso": per questi serve HTTPS.
- **Metodo completo (Android):** collega il telefono via USB con il debug USB attivo. Sul computer apri `chrome://inspect` → *Port forwarding* → `8000` → `localhost:8000`.
  Sul telefono apri `http://localhost:8000`: tutte le funzioni sono attive.

---

## 4. Pubblicazione su HTTPS (gratuita)

Va bene qualsiasi hosting statico con HTTPS. Si carica la cartella così com'è, senza compilazione. Esempi gratuiti:

- **GitHub Pages:** crea un repository, carica il contenuto della cartella, poi *Settings → Pages → Deploy from branch*.
  L'app funziona anche in una sottocartella (es. `https://utente.github.io/installazione/`) perché usa percorsi relativi.
- **Netlify** o **Cloudflare Pages** (piani gratuiti): trascina la cartella nel pannello di deploy.

Dopo la pubblicazione, apri il link una volta con il telefono **connesso a Internet**: app e audio vengono salvati e da quel momento funziona anche offline.

---

## 5. Installazione sul telefono

**Android (Chrome):** apri il link → menu ⋮ → **Installa app** (o "Aggiungi a schermata Home") → conferma.
L'app si apre a schermo intero, in verticale.

**iPhone (Safari):** apri il link → pulsante Condividi → **Aggiungi alla schermata Home**.

---

## 6. Uso durante l'installazione

1. Collega le cuffie Bluetooth dalle **impostazioni Bluetooth del telefono**.
2. Apri l'app e attendi che i tre pannelli risultino "pronto".
3. Tocca **AVVIA INSTALLAZIONE**: questo tocco sblocca l'audio (obbligatorio per le regole dei browser).
4. Tocca **1**, **2** o **3** seguendo il visitatore. Il pannello selezionato ha bordo bianco e l'etichetta "▶ SELEZIONATO".
   In alto compaiono lo stato e la barra arancione del crossfade. La barra verticale in ogni pannello mostra il volume attuale della traccia.
5. **STOP** sfuma e ferma tutto, conservando le posizioni. Toccando di nuovo un pannello, la sua traccia riprende da dove era rimasta.
6. Tieni l'app aperta e in primo piano.

Comportamento delle tracce:
- **mai avviata** → parte dall'inizio;
- **in pausa** → riprende esattamente dalla posizione salvata;
- **terminata** → resta ferma, senza ripartire da sola. Toccando di nuovo il pannello riparte dall'inizio.
- Toccare il pannello già attivo non fa nulla.

Nelle impostazioni trovi:
- durata del crossfade (0,5–10 s, predefinita 2 s) e durata della dissolvenza STOP;
- volume di ogni traccia;
- "schermo sempre acceso";
- protezione dell'uscita audio;
- il registro degli eventi, utile per capire cosa è successo in caso di problemi.

---

## 7. Come funziona (scelte tecniche)

- **Un solo `AudioContext`** per tutta la sessione, creato all'apertura e attivato dal tocco su AVVIA.
- Grafo per ogni traccia: `AudioBufferSourceNode → GainNode (dissolvenze) → GainNode (volume) → master → uscita`.
- **Pausa reale:** quando una traccia finisce di sfumare, la sua sorgente viene fermata e scollegata, e la posizione viene salvata. Nessuna traccia resta a "volume zero" in esecuzione. Alla ripresa si crea una nuova sorgente dalla posizione salvata.
- **Crossfade equal-power**, calcolato in modo che la potenza totale non superi mai quella di una sola traccia, anche con pressioni rapide e transizioni sovrapposte:
  - la traccia uscente usa `cos`;
  - quella entrante usa `√(v0² + (1−v0²)·sin²)`, partendo dal volume attuale.

  Se si torna su una traccia che stava sfumando, la dissolvenza si inverte dal volume attuale, senza interruzioni. Le curve sono programmate come rampe fitte e continue: niente salti di volume e quindi niente click.
- Tutte le tracce coinvolte in una transizione usano **lo stesso istante di riferimento**, così restano allineate.
- **Memoria:** gli audio decodificati occupano circa 10 MB per minuto stereo (circa 30 MB per tre tracce da 1 minuto). Quando un file viene sostituito, il precedente viene rilasciato.
  Per tracce molto lunghe (oltre 20 minuti) l'app segnala l'uso di memoria nel registro.
- **Schermo sempre acceso** tramite Screen Wake Lock API, se supportata. Viene riattivato quando si torna all'app; se non è disponibile compare un avviso.
- **AudioContext sospeso o interrotto** (chiamata, sistema): compare un banner con **RIPRENDI AUDIO**. Le posizioni restano conservate.
- **Protezione uscita audio (best effort):** l'app riproduce un audio silenzioso con un elemento `<audio>`. Su Android, quando si scollegano le cuffie o un'altra app prende l'audio, Chrome di norma mette in pausa questo elemento. L'app se ne accorge, sfuma tutto in 0,4 s e mostra un avviso, invece di continuare dall'altoparlante. Si può disattivare dalle impostazioni.
  Su iPhone lo stesso elemento aiuta a non far silenziare l'audio dal tasto silenzioso. Dove disponibile viene anche impostato `navigator.audioSession.type = 'playback'`.

---

## 8. Compatibilità (cosa è verificato e cosa no)

| Ambiente | Stato |
|---|---|
| Chrome (motore desktop, emulazione Pixel 7) | **Testato** automaticamente: 44/44 verifiche superate, più un test di durata di 10 minuti (vedi §10) |
| Chrome su Android, browser e PWA installata | Obiettivo principale. Usa solo API supportate da Chrome Android recente. **Da verificare sul telefono reale** con la procedura del §9 |
| Safari su iPhone, browser e PWA | Compatibilità secondaria, **non testata**. Limiti noti di iOS: l'audio si ferma se blocchi lo schermo o metti l'app in background; il wake lock richiede iOS 16.4 o successivo e, nelle app aggiunte alla schermata Home, su alcune versioni precedenti a iOS 18.4 può non funzionare |
| Scelta delle cuffie dall'app | **Non possibile**: l'app suona sull'uscita scelta dal sistema operativo |
| Funzionamento a schermo spento | Non garantito, e non richiesto |

---

## 9. Procedura di verifica manuale sul telefono

Non ho potuto provare l'app su uno smartphone fisico. Esegui questi controlli su Android (Chrome e PWA installata) e, se ti serve, su iPhone.

| # | Scenario | Cosa fare | Risultato atteso |
|---|---|---|---|
| 1 | Avvio prima traccia | AVVIA INSTALLAZIONE → tocca 1 | Il pannello 1 sale di volume in 2 s; stato "IN ENTRATA", poi "IN RIPRODUZIONE"; il tempo scorre |
| 2 | 1 → 2 | Dopo qualche secondo tocca 2 | Per 2 s si sentono entrambe (1 scende, 2 sale), poi solo la 2; il pannello 1 mostra "IN PAUSA" e la posizione |
| 3 | 2 → 3 | Tocca 3 | Come sopra, resta solo la 3 |
| 4 | 3 → 1 | Tocca 1 | La 1 rientra con crossfade |
| 5 | Ripresa posizione | Annota la posizione della 1 in pausa, poi ritoccala | Riparte esattamente da lì (verifica a orecchio che non ricominci da capo) |
| 6 | Pressioni rapide | Tocca 1-2-3 velocemente durante un crossfade | Nessun picco di volume né scatti; dopo 2 s si sente solo la 3 |
| 7 | STOP | Tocca STOP | Dissolvenza di 2 s fino al silenzio; stato "FERMO · posizioni conservate" |
| 8 | Ripresa dopo STOP | Tocca un pannello | Riparte dalla sua posizione precedente |
| 9 | Sostituzione file | Impostazioni → Carica audio Pannello 2 mentre suona la 2 | Viene chiesta conferma; dopo la conferma la traccia sfuma e viene sostituita; gli altri pannelli restano invariati |
| 10 | File non supportato | Carica un file non audio (es. un PDF rinominato .mp3) | Messaggio di errore rosso, l'audio precedente resta |
| 11 | Cuffie Bluetooth | Collega le cuffie, avvia, cambia pannelli; poi spegni le cuffie mentre suona | L'audio esce dalle cuffie. Allo scollegamento l'audio dovrebbe fermarsi con un avviso (se il telefono segnala l'evento). Ricollega le cuffie, poi tocca un pannello |
| 12 | Uso prolungato | Lascia l'app in uso per 30–60 minuti cambiando pannello ogni tanto | Nessun calo, nessun blocco; il registro eventi non mostra errori rossi |

Controlli extra consigliati:
- Chiudi e riapri la PWA: i file caricati dal telefono devono esserci ancora.
- Metti il telefono in modalità aereo e riapri l'app: deve funzionare offline.
- Verifica che lo schermo resti acceso (in basso: "Schermo sempre acceso: attivo").

---

## 10. Test automatici eseguiti

Eseguiti in Chrome headless con emulazione Pixel 7 e audio reale elaborato dalla Web Audio API:

- Scenari 1–10 del §9, più STOP a metà crossfade, traccia che termina (resta ferma, poi riparte da 0), AudioContext sospeso e ripresa, interruzione simulata dell'uscita audio, persistenza dei file dopo la riapertura, ripristino del predefinito e service worker attivo.
- **Click e picchi misurati sull'uscita reale** con tre toni puri (440/660/880 Hz, ampiezza 0,5) durante crossfade, cambi rapidi e STOP:
  - nessun salto tra campioni oltre quanto prodotto dalle sinusoidi stesse;
  - livello RMS mai sopra quello di una singola traccia a volume pieno (scarto +0,00 dB).
- Stress test: 300 pressioni casuali (pannelli e STOP) a intervalli da 20 ms a 1,2 s. Alla fine suona solo il pannello selezionato, nessuna sorgente resta attiva per le tracce in pausa e la potenza non supera mai 1.
- Test di durata: 10 minuti di cambi casuali con controllo continuo degli invarianti e della memoria.

Il Bluetooth reale, il comportamento a schermo bloccato e iOS non sono verificabili in questo modo: per questi vale la procedura manuale del §9.

---

## 11. Problemi comuni

- **Non si sente nulla:** controlla il volume multimediale del telefono e che le cuffie siano collegate. Su iPhone verifica anche la modalità silenziosa. Guarda il banner in alto e il registro eventi nelle impostazioni.
- **"AUDIO SOSPESO":** tocca RIPRENDI AUDIO.
- **Lo schermo si spegne:** il browser non supporta il wake lock. Allunga lo spegnimento automatico nelle impostazioni del telefono.
- **I nuovi file del server non compaiono:** quel pannello usa un file caricato dal telefono. Tocca "Ripristina audio predefinito". Verifica anche di aver aumentato `CACHE_VERSION`.
