// Estado global mutável da aplicação (mesma coisa que já existia como variáveis soltas no
// arquivo único original — mantido como globals para não introduzir risco nesta fase).

let parsedProjectsList = [];

let activePieChartInstance = null;
let chartGanttInstance = null;
let chartPriorityInstance = null;
let chartImportanceInstance = null;
let chartStatusGeralInstance = null;
let chartEncerradosImpInstance = null;
let chartEisenhowerInstance = null;
let chartDeliveriesTrendInstance = null;

let isDrilledDown = false;
let currentClassificationSelected = "";
let currentChartSource = 'ativos';

// Variáveis de Filtro por Data
let chartFilterStartDate = null;
let chartFilterEndDate = null;

// Variáveis Globais de Busca
let searchMatches = [];
let currentSearchIndex = 0;
let lastSearchTerm = "";

let activeSorts = { ativos: 'none', parados: 'none', backlog: 'none', suspensos: 'none', encerrados: 'none', ciintec: 'none' };

// Contratos — planilha separada do portfólio de projetos, uma aba por ano (CONTRATOS_ABAS).
// contractsList/contractsExtras refletem sempre o ano selecionado (contratosAnoSelecionado);
// contratosByYear guarda os dados já lidos de cada ano: { [ano]: { contracts, extras } | { erro: true } }.
let contractsList = [];
let contractsExtras = []; // "Custos Adicionais Previstos" do ano selecionado (fora dos totais do orçamento)
let contratosByYear = {};
let contratosAnoSelecionado = null;
let chartContratosOrcamentoInstance = null;
let chartContratosAcumuladoMesInstance = null;

// Planejamento (Planej. Estratégico / Plano Governo) — comparação de PE_METAS/PG_PROPOSTAS
// (js/planejamento-data.js) contra parsedProjectsList, feita em js/render-planejamento.js.
let peMetasLive = null; // metas lidas ao vivo da aba "Planej. Estrategico"; null = ainda não carregou
let pgPropostasLive = null; // propostas lidas ao vivo da aba "Plano Governo"; null = ainda não carregou
let chartPlanEstrategicoInstance = null;
let chartPlanoGovernoInstance = null;
