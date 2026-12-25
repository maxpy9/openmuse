# OpenMuse

Un agente personale open-source, da tenere sul tuo server. Crei agenti con un ruolo preciso, li metti in squadra e segui il loro lavoro in tempo reale. Tutti i modelli passano dall'API di [FreeAI](https://www.freeai.com).

Progetto indipendente, ispirato agli agenti personali come Muse. Non è affiliato a Meta e non ne usa codice o grafica.

## Cosa fa

- **Agenti su misura**: nome, ruolo, istruzioni, strumenti e modello per ciascuno.
- **Squadre con coordinatore**: un agente divide il lavoro, gli altri lo svolgono anche in parallelo.
- **Squadre in sequenza**: ogni agente parte dal risultato del precedente.
- **Squadre da un obiettivo**: descrivi il lavoro, OpenMuse propone gli agenti e tu decidi se salvarli.
- **Lavoro in background**: puoi chiudere la pagina, il server continua.
- **Strumenti**: ricerca e lettura web, file condivisi con anteprima, memoria, invio di dati a servizi web.
- **Approvazione**: gli invii a servizi web partono solo dopo il tuo sì.

## Avvio

Serve Node.js 22.9 o successivo. Non ci sono dipendenze da installare.

```sh
cp .env.example .env    # inserisci FREEAI_API_KEY
npm start               # http://localhost:3000
```

Con Docker, raggiungibile anche dal telefono:

```sh
docker build -t openmuse .
docker run -d -p 3000:3000 -v openmuse:/data \
  -e FREEAI_API_KEY=... -e OPENMUSE_PASSWORD=... openmuse
```

Oppure gratis su Cloudflare Workers, senza un server tuo e già con HTTPS:

```sh
npx wrangler deploy
npx wrangler secret put OPENMUSE_PASSWORD   # lunga e casuale
npx wrangler secret put FREEAI_API_KEY
```

Senza i due segreti il Worker non risponde. I dati stanno in un Durable Object del tuo account.

Per averlo come app su iPhone: apri l'indirizzo in Safari, poi Condividi > Aggiungi alla schermata Home.

Con Docker, fuori dalla rete di casa, mettilo dietro HTTPS. Le altre impostazioni sono in `.env.example`.

## Limiti da conoscere

- È pensato per una persona: la password dà accesso a tutto.
- Agenti, chat e file sono salvati senza cifratura propria nella cartella dei dati o nel Durable Object. I messaggi vengono inviati a FreeAI e ai modelli che usa.
- Una pagina web ostile può provare a manipolare un agente. Dai a ogni agente solo gli strumenti che gli servono e leggi bene ciò che approvi.
- Gli agenti scrivono codice ma non lo eseguono.
- Senza configurazione la ricerca usa solo Wikipedia. Per tutto il web imposta `TAVILY_API_KEY` o `SEARXNG_URL`. Leggere una pagina di cui dai l'indirizzo funziona comunque.
- Un lavoro in corso si interrompe se il server si riavvia.
- Non si collega ancora a email, calendario o WhatsApp.

## Sviluppo

`npm run dev` riavvia il server a ogni modifica, `npm test` esegue i test contro un finto FreeAI.

| File | Contenuto |
|---|---|
| `lib/engine.js` | Agenti, squadre, approvazioni |
| `lib/llm.js` | Client FreeAI |
| `lib/tools.js`, `lib/net.js` | Strumenti e protezioni di rete |
| `lib/store.js` | Salvataggio dei dati |
| `lib/app.js`, `public/` | API e interfaccia |
| `server.js`, `lib/disk.js` | Avvio con Node e dati su disco |
| `worker.js`, `wrangler.jsonc` | Avvio e dati su Cloudflare |

Per aggiungere uno strumento basta una voce in `TOOLS` (`lib/tools.js`); con `approval: true` chiederà il permesso.

Licenza MIT.
