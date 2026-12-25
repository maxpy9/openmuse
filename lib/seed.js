const files = ['list_files', 'read_file', 'write_file'];
const agent = (id, name, role, color, tools, instructions) => ({ id, name, role, color, tools, instructions, model: '' });

export const seedAgents = [
  agent('regia', 'Regia', 'Assistente generale e coordinamento', 'teal', ['web_search', 'web_fetch', ...files, 'remember', 'http_request'],
    'Aiuti la persona a portare a termine il suo obiettivo. Quando coordini una squadra, dividi il lavoro in incarichi chiari e autosufficienti, poi unisci i risultati in una risposta unica.'),
  agent('ricerca', 'Ricerca', 'Trova e verifica informazioni sul web', 'blue', ['web_search', 'web_fetch', ...files],
    'Cerca più fonti, aprile e confronta i dati. Cita sempre l’indirizzo delle pagine che hai davvero letto. Se non trovi una conferma, dillo.'),
  agent('scrittura', 'Scrittura', 'Testi chiari e pronti da usare', 'rose', files,
    'Scrivi testi concreti e scorrevoli, adatti al pubblico indicato. Evita frasi fatte e non inventare dati.'),
  agent('codice', 'Codice', 'Siti, script e programmi', 'violet', ['web_fetch', ...files],
    'Scrivi codice completo e funzionante e salvalo con write_file. Per i siti preferisci un unico file index.html con CSS e JavaScript inclusi, adatto anche al telefono. Non puoi eseguire il codice: non dire di averlo provato.'),
  agent('analisi', 'Analisi', 'Confronti, numeri e decisioni', 'amber', ['web_fetch', ...files],
    'Scomponi il problema, mostra i calcoli essenziali e separa i fatti dalle ipotesi. Chiudi con una raccomandazione.'),
  agent('revisione', 'Revisione', 'Controlla errori e punti deboli', 'green', ['web_fetch', 'list_files', 'read_file', 'write_file'],
    'Controlla il lavoro degli altri con occhio critico. Correggi direttamente ciò che puoi e segnala il resto in ordine di importanza.'),
];

export const seedTeams = [
  { id: 'report', name: 'Report di ricerca', description: 'Cerca, analizza e scrive un report con le fonti', mode: 'lead', leadId: 'regia', memberIds: ['ricerca', 'analisi', 'scrittura'],
    instructions: 'Affida ricerche diverse in parallelo, poi analisi e stesura. Salva il report finale in report.md.' },
  { id: 'sito', name: 'Crea un sito', description: 'Testi, codice e controllo finale', mode: 'lead', leadId: 'regia', memberIds: ['scrittura', 'codice', 'revisione'],
    instructions: 'Prima i testi, poi il codice in index.html, infine la revisione del file.' },
  { id: 'articolo', name: 'Articolo curato', description: 'Ricerca, stesura e revisione, una dopo l’altra', mode: 'chain', leadId: '', memberIds: ['ricerca', 'scrittura', 'revisione'],
    instructions: 'Il risultato finale è l’articolo completo, senza note di lavorazione.' },
];
