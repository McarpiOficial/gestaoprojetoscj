// Contratos: lê as abas de uma planilha separada do portfólio de projetos, uma por ano
// (ver CONTRATOS_SPREADSHEET_ID/CONTRATOS_ABAS em js/config.js): "Em Execução 2026", "Previsto 2027"...
// Acompanhamento mostra sempre o ano em execução (CONTRATOS_ANO_EM_EXECUCAO); Indicadores Gestão tem
// um seletor "Visão" para consultar os demais anos (série histórica / previsão).
// Independente da cadeia principal de fetch — se falhar, só as views de Contratos ficam indisponíveis.
//
// Layout da aba (linhas de título mescladas nas primeiras linhas, dados a partir da 1ª linha
// com Fornecedor preenchido): Nro | Fornecedor | Contrato | Vencimento Contrato |
// Compra Direta ou Licitação | Observação | Responsavel | (Mês | Gasto) x12 | Total Previsto |
// Total Gasto. Todas as linhas de contrato entram nos totais (inclusive "não será renovado"), para
// bater com o SUBTOTAL da planilha.
// A resolução de coluna é por nome do cabeçalho (com fallback posicional) para resistir a
// pequenos ajustes de layout na planilha, no mesmo espírito de processSheetTable.

// Tabelas da tela Acompanhamento (sempre o ano em execução) e da tela Indicadores Gestão (ano
// escolhido no seletor "Visão").
const CONTRATOS_TABELAS_ACOMPANHAMENTO = ['contratos-acompanhamento-body'];
const CONTRATOS_TABELAS_INDICADORES = ['contratos-5meses-body', 'contratos-desvio-body', 'contratos-futuros-body', 'contratos-extras-body'];

// Mostra uma mensagem (erro ou "carregando") nas tabelas indicadas.
function showContratosMensagem(ids, texto, cor) {
    const msg = `<tr><td colspan="6" style="text-align:center; padding:24px; color:${cor};">${texto}</td></tr>`;
    ids.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = msg;
    });
}

function showContratosError(ids) {
    showContratosMensagem(ids, 'Não foi possível carregar os dados de Contratos.', 'var(--color-danger)');
}

// Ano que as telas de Contratos mostram ao abrir: o ano em execução (não o do calendário, para a
// visão não "pular" sozinha para a aba de previsão na virada do ano).
function getContratosAnoPadrao() {
    return CONTRATOS_ABAS.some(a => a.ano === CONTRATOS_ANO_EM_EXECUCAO) ? CONTRATOS_ANO_EM_EXECUCAO : CONTRATOS_ABAS[0].ano;
}

// Lê todas as abas de Contratos (uma por ano). Cada ano é independente: se uma aba falhar, só a
// visão daquele ano fica indisponível.
function fetchContratosData() {
    if (contratosAnoSelecionado === null) contratosAnoSelecionado = getContratosAnoPadrao();
    syncContratosAnoSelects();

    CONTRATOS_ABAS.forEach(aba => {
        const handlerName = `handleContratosResponse_${aba.ano}`;
        window[handlerName] = response => handleContratosResponse(aba.ano, response);

        const scriptId = `contratos-jsonp-${aba.ano}`;
        const oldScript = document.getElementById(scriptId);
        if (oldScript) oldScript.remove();

        const script = document.createElement('script');
        script.id = scriptId;
        script.onerror = () => {
            contratosByYear[aba.ano] = { erro: true };
            if (aba.ano === CONTRATOS_ANO_EM_EXECUCAO) renderContratosAcompanhamento();
            if (aba.ano === contratosAnoSelecionado) applyContratosAno();
        };
        const antiCache = new Date().getTime();
        script.src = `https://docs.google.com/spreadsheets/d/${CONTRATOS_SPREADSHEET_ID}/gviz/tq?sheet=${encodeURIComponent(aba.sheet)}&tq=select *&nocache=${antiCache}&tqx=responseHandler:${handlerName}`;
        document.body.appendChild(script);
    });
}

// Retorna { contracts, extras }. "extras" = grupo "Custos Adicionais Previstos" (aba de previsão),
// que vem depois do SUBTOTAL: são custos previstos mas ainda sem decisão de entrar no orçamento,
// por isso ficam fora de contracts (e portanto de todos os totais/gráficos).
function parseContratosSheet(response) {
    if (!response || !response.table) return { contracts: [], extras: [] };

    const cols = response.table.cols.map(c => normalizeString(c ? c.label : ''));
    const rows = response.table.rows;

    const findCol = (needle, fallbackIdx) => {
        const target = normalizeString(needle);
        const idx = cols.findIndex(c => c === target || c.includes(target));
        return idx !== -1 ? idx : fallbackIdx;
    };

    const idxNro = findCol('Nro', 0);
    const idxFornecedor = findCol('Fornecedor', 1);
    const idxVencimento = findCol('Vencimento Contrato', 3);
    const idxTipo = findCol('Compra Direta ou Licitação', 4);
    const idxResponsavel = findCol('Responsavel', 6);
    const idxObservacao = findCol('Observação', 5); // nas abas de previsão traz a periodicidade (Mensal, Anual...)

    // Pares (Mês, Gasto) — localizados pelo nome do mês, com fallback posicional a partir da
    // coluna 7 (após Responsavel, 2 colunas por mês), caso o cabeçalho não seja reconhecido.
    // (A aba de previsão tem uma coluna "Moeda" a mais antes de Janeiro; por isso a busca por nome.)
    const monthCols = MONTHS_BR.map((mes, i) => {
        const idxMes = findCol(mes, 7 + i * 2);
        return { mes, idxPrevisto: idxMes, idxGasto: idxMes + 1 };
    });

    const results = [];
    const extras = [];
    let emCustosAdicionais = false;
    rows.forEach(row => {
        if (!row || !row.c) return;
        // Células numéricas: usa o valor bruto (v), não o texto formatado (f), que arredonda para
        // 2 casas e faz a soma dos meses divergir em centavos do total da planilha.
        const cellValues = row.c.map(cell => cell ? (typeof cell.v === 'number' ? cell.v : (cell.f !== undefined && cell.f !== null ? cell.f : cell.v)) : '');
        const cellStr = (idx) => (cellValues[idx] !== undefined && cellValues[idx] !== null) ? cellValues[idx].toString().trim() : '';

        const fornecedor = cellStr(idxFornecedor);
        if (!fornecedor || normalizeString(fornecedor) === 'fornecedor') return;

        // Título do grupo "Custos Adicionais Previstos": tudo o que vier depois (com valores) é
        // custo adicional, não contrato.
        // (normalizeString remove os espaços, por isso "custosadicionais")
        if (normalizeString(fornecedor).startsWith('custosadicionais')) {
            emCustosAdicionais = true;
            return;
        }

        // Linhas de rodapé (SUBTOTAL, nota "Planilha oficial da DA", link da planilha) não têm
        // número em Nro (coluna A). Uma linha sem Nro só é contrato quando traz valores e não é
        // uma linha de subtotal/total — assim somamos tudo que a planilha soma (ex.: contrato
        // ainda sem número) sem contar o SUBTOTAL como se fosse mais um contrato.
        const semNro = !cellStr(idxNro);
        if (semNro && /^\s*(sub\s*)?total\b/i.test(fornecedor)) return;

        const vencimentoStr = cellStr(idxVencimento);
        const monthly = monthCols.map(mc => {
            // Só conta como "informado" quando há um valor numérico de fato lançado. Célula vazia
            // e célula com "-" (o jeito que a planilha marca ausência de valor) são igualmente
            // "sem pagamento informado" para o quadro abaixo.
            const rawGasto = cellValues[mc.idxGasto];
            const rawGastoStr = (rawGasto !== undefined && rawGasto !== null) ? rawGasto.toString().trim() : '';
            const isPlaceholder = rawGastoStr === '' || /^[-–—]+$/.test(rawGastoStr);
            return {
                mes: mc.mes,
                previsto: parseBrazilianCurrency(cellValues[mc.idxPrevisto]),
                gasto: parseBrazilianCurrency(rawGasto),
                gastoInformado: !isPlaceholder
            };
        });

        const totalPrevisto = monthly.reduce((acc, m) => acc + m.previsto, 0);
        const totalGasto = monthly.reduce((acc, m) => acc + m.gasto, 0);
        // Sem Nro e sem nenhum valor = nota/link de rodapé, não um contrato.
        if (semNro && totalPrevisto === 0 && totalGasto === 0) return;

        // Custos adicionais: sem totais por mês — guardamos só o total geral previsto e gasto.
        if (emCustosAdicionais) {
            extras.push({
                fornecedor,
                periodicidade: cellStr(idxObservacao) || '-',
                totalPrevisto,
                totalGasto
            });
            return;
        }

        results.push({
            fornecedor,
            vencimentoStr,
            vencimentoDate: parseBrazilianDate(vencimentoStr),
            tipoContratacao: cellStr(idxTipo) || '-',
            responsavel: cellStr(idxResponsavel) || '-',
            monthly,
            totalPrevisto,
            totalGasto
        });
    });

    return { contracts: results, extras };
}

function handleContratosResponse(ano, response) {
    contratosByYear[ano] = parseContratosSheet(response);
    if (contratosAnoSelecionado === null) contratosAnoSelecionado = getContratosAnoPadrao();
    // Acompanhamento é sempre o ano em execução; Indicadores seguem o seletor "Visão".
    if (ano === CONTRATOS_ANO_EM_EXECUCAO) {
        populateContratosResponsavelFilter();
        renderContratosAcompanhamento();
    }
    if (ano === contratosAnoSelecionado) applyContratosAno();
}

// --- Seleção de ano em Indicadores Gestão (série histórica) -----------------------------

// Mês de referência ("mês corrente") para um ano: no ano atual é o mês real; num ano futuro ainda
// não passou nenhum mês (0); num ano já encerrado, passaram todos (12).
function getContratosMesReferencia(ano) {
    const now = new Date();
    const anoAtual = now.getFullYear();
    if (ano === undefined) ano = getContratosAnoExibido();
    if (ano === anoAtual) return now.getMonth();
    return ano > anoAtual ? 0 : 12;
}

function getContratosAnoExibido() {
    return contratosAnoSelecionado === null ? getContratosAnoPadrao() : contratosAnoSelecionado;
}

// Seletor de ano de Indicadores Gestão.
function syncContratosAnoSelects() {
    const select = document.getElementById('select-ano-contratos-ind');
    if (!select) return;
    select.innerHTML = CONTRATOS_ABAS.map(a => `<option value="${a.ano}">${escapeHtml(a.rotulo)}</option>`).join('');
    if (contratosAnoSelecionado !== null) select.value = String(contratosAnoSelecionado);
}

function setContratosAno(ano) {
    ano = Number(ano);
    if (!CONTRATOS_ABAS.some(a => a.ano === ano)) return;
    contratosAnoSelecionado = ano;
    applyContratosAno();
}

// Carrega o ano selecionado em contractsList/contractsExtras e redesenha Indicadores Gestão
// (o Acompanhamento não muda: é sempre o ano em execução).
function applyContratosAno() {
    syncContratosAnoSelects();
    const dados = contratosByYear[contratosAnoSelecionado];

    if (!dados) {
        contractsList = [];
        contractsExtras = [];
        showContratosMensagem(CONTRATOS_TABELAS_INDICADORES, `Carregando dados de ${contratosAnoSelecionado}...`, 'var(--text-muted)');
        return;
    }
    if (dados.erro) {
        contractsList = [];
        contractsExtras = [];
        showContratosError(CONTRATOS_TABELAS_INDICADORES);
        return;
    }

    contractsList = dados.contracts;
    contractsExtras = dados.extras;
    renderContratosIndicadores();
}

// Preenche o select de Responsável (Acompanhamento) com os valores distintos do ano em execução,
// mantendo a seleção atual quando ainda for válida após um "Atualizar Dados".
function populateContratosResponsavelFilter() {
    const select = document.getElementById('select-resp-contratos');
    if (!select) return;

    const dadosAcomp = contratosByYear[CONTRATOS_ANO_EM_EXECUCAO];
    const listaAcomp = dadosAcomp && dadosAcomp.contracts ? dadosAcomp.contracts : [];
    const current = select.value;
    const responsaveis = [...new Set(listaAcomp.map(c => c.responsavel).filter(r => r && r !== '-'))]
        .sort((a, b) => a.localeCompare(b, 'pt-BR'));

    select.innerHTML = '<option value="">Todos os Responsáveis</option>' +
        responsaveis.map(r => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('');

    if (responsaveis.includes(current)) select.value = current;
}

// --- View "Acompanhamento" -------------------------------------------------------------

function renderContratosAcompanhamento() {
    const tbody = document.getElementById('contratos-acompanhamento-body');
    if (!tbody) return;

    // Acompanhamento é sempre o ano em execução (aba "Em Execução"), independente do seletor
    // "Visão" de Indicadores Gestão.
    const yearNow = CONTRATOS_ANO_EM_EXECUCAO;
    const anoEl = document.getElementById('contratos-ano-atual');
    if (anoEl) anoEl.innerText = yearNow;

    const dadosAcomp = contratosByYear[CONTRATOS_ANO_EM_EXECUCAO];
    if (!dadosAcomp) {
        showContratosMensagem(CONTRATOS_TABELAS_ACOMPANHAMENTO, 'Carregando dados de Contratos...', 'var(--text-muted)');
        return;
    }
    if (dadosAcomp.erro) {
        showContratosError(CONTRATOS_TABELAS_ACOMPANHAMENTO);
        return;
    }
    const listaAcomp = dadosAcomp.contracts;

    const searchInput = document.getElementById('input-busca-contratos');
    const term = searchInput ? normalizeString(searchInput.value) : '';
    const sortSelect = document.getElementById('select-sort-contratos');
    const dir = sortSelect ? sortSelect.value : 'asc';
    const respSelect = document.getElementById('select-resp-contratos');
    const respFilter = respSelect ? respSelect.value : '';

    let items = listaAcomp.filter(c => {
        if (term && !normalizeString(c.fornecedor).includes(term)) return false;
        if (respFilter && c.responsavel !== respFilter) return false;
        return true;
    });

    items.sort((a, b) => {
        if (!a.vencimentoDate && !b.vencimentoDate) return 0;
        if (!a.vencimentoDate) return 1;
        if (!b.vencimentoDate) return -1;
        return dir === 'desc' ? (b.vencimentoDate - a.vencimentoDate) : (a.vencimentoDate - b.vencimentoDate);
    });

    tbody.innerHTML = items.map(c => {
        const isExpiringThisYear = c.vencimentoDate && c.vencimentoDate.getFullYear() === yearNow;
        return `
        <tr class="${isExpiringThisYear ? 'row-contract-expiring' : ''}">
            <td class="col-contrato-forn" data-label="Fornecedor / Objeto">${escapeHtml(c.fornecedor)}</td>
            <td class="col-contrato-venc" data-label="Vencimento">${escapeHtml(c.vencimentoStr) || '-'}</td>
            <td class="col-contrato-valor" data-label="Total Previsto (Ano)">${formatCurrencyBRL(c.totalPrevisto)}</td>
            <td class="col-contrato-valor" data-label="Total Pago (Ano)">${formatCurrencyBRL(c.totalGasto)}</td>
            <td class="col-contrato-tipo" data-label="Tipo de Contratação">${escapeHtml(c.tipoContratacao)}</td>
            <td class="col-contrato-resp" data-label="Responsável">${escapeHtml(c.responsavel)}</td>
        </tr>`;
    }).join('') || '<tr><td colspan="6" style="text-align:center; padding:32px;">Nenhum contrato encontrado.</td></tr>';

    renderContratosSemPagamento();
}

// Contratos com previsto orçado num mês anterior ao atual (deste ano) cujo Gasto não foi
// preenchido — distingue de "-" (que na planilha significa "sem gasto neste mês", já
// informado) olhando o texto bruto da célula em parseContratosSheet (gastoInformado).
function getContratosSemPagamento() {
    // Quadro do Acompanhamento: sempre o ano em execução.
    const currentMonthIndex = getContratosMesReferencia(CONTRATOS_ANO_EM_EXECUCAO); // 0 = Janeiro; 12 = ano já encerrado
    const dadosAcomp = contratosByYear[CONTRATOS_ANO_EM_EXECUCAO];
    const listaAcomp = dadosAcomp && dadosAcomp.contracts ? dadosAcomp.contracts : [];

    const contratosComGap = listaAcomp
        .map(c => ({
            contrato: c,
            gaps: c.monthly
                .map((m, idx) => ({ ...m, idx }))
                .filter(m => m.idx < currentMonthIndex && m.previsto > 0 && !m.gastoInformado)
        }))
        .filter(x => x.gaps.length > 0);

    const mesesComGap = [...new Set(contratosComGap.flatMap(x => x.gaps.map(g => g.idx)))].sort((a, b) => a - b);

    return { contratosComGap, mesesComGap, currentMonthIndex };
}

function renderContratosSemPagamento() {
    const container = document.getElementById('contratos-sem-pagamento-container');
    if (!container) return;

    const { contratosComGap, mesesComGap, currentMonthIndex } = getContratosSemPagamento();

    const titleEl = document.getElementById('contratos-sem-pagamento-title');
    if (titleEl) {
        titleEl.innerText = currentMonthIndex === 0
            ? 'Contratos sem Pagamento Informado'
            : (currentMonthIndex >= 12
                ? 'Contratos sem Pagamento Informado (ano completo)'
                : `Contratos sem Pagamento Informado (meses anteriores a ${MONTHS_BR[currentMonthIndex]})`);
    }

    if (currentMonthIndex === 0) {
        container.innerHTML = '<div style="color:var(--text-muted); font-size:13px; padding: 4px 0 12px;">Ainda não há meses anteriores no ano para analisar.</div>';
        return;
    }

    if (contratosComGap.length === 0) {
        container.innerHTML = '<div style="color:var(--color-success); font-size:13px; font-weight:600; padding: 4px 0 12px;"><i class="ph-bold ph-check-circle"></i> Nenhum contrato com pagamento não informado nos meses anteriores.</div>';
        return;
    }

    const mesAbrev = idx => MONTHS_BR[idx].slice(0, 3);
    const theadMeses = mesesComGap.map(idx => `<th class="col-contrato-valor">${mesAbrev(idx)} Prev</th><th class="col-contrato-valor">${mesAbrev(idx)} Pag</th>`).join('');

    const rows = contratosComGap.map(({ contrato, gaps }) => {
        const gapByIdx = new Map(gaps.map(g => [g.idx, g]));
        // "-" esmaecido = este mês não é lacuna para este contrato (já tinha pagamento
        // lançado, ou não havia previsto). Valor em destaque = lacuna real, para não parecer
        // que todo "-" na tabela é um problema de dado.
        const cells = mesesComGap.map(idx => {
            const gap = gapByIdx.get(idx);
            if (!gap) return `<td class="col-contrato-valor" style="color:var(--text-muted);" data-label="Previsto ${MONTHS_BR[idx]}">-</td><td class="col-contrato-valor" style="color:var(--text-muted);" data-label="Pago ${MONTHS_BR[idx]}">-</td>`;
            return `<td class="col-contrato-valor" style="color:var(--color-warning-dark); font-weight:var(--fw-bold);" data-label="Previsto ${MONTHS_BR[idx]}">${formatCurrencyBRL(gap.previsto)}</td><td class="col-contrato-valor" data-label="Pago ${MONTHS_BR[idx]}"></td>`;
        }).join('');
        return `<tr><td class="col-contrato-forn" data-label="Fornecedor / Objeto">${escapeHtml(contrato.fornecedor)}</td>${cells}</tr>`;
    }).join('');

    container.innerHTML = `
        <div style="font-size: var(--fs-xs); color: var(--text-muted); margin-bottom: 8px;">
            <span style="color: var(--color-warning-dark); font-weight: var(--fw-bold);">Valor em destaque</span> = lacuna real (tinha previsto, sem pagamento lançado).
            <span style="color: var(--text-muted);">"-" esmaecido</span> = este mês não é lacuna para este contrato.
        </div>
        <div class="table-responsive table-gridlines" style="max-height: 360px;">
            <table>
                <thead><tr><th class="col-contrato-forn">Fornecedor / Objeto</th>${theadMeses}</tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
    `;
}

// --- View "Indicadores Gestão" ----------------------------------------------------------

function getContratosMonthlyTotals() {
    return MONTHS_BR.map((mes, i) => ({
        mes,
        previsto: contractsList.reduce((acc, c) => acc + (c.monthly[i] ? c.monthly[i].previsto : 0), 0),
        gasto: contractsList.reduce((acc, c) => acc + (c.monthly[i] ? c.monthly[i].gasto : 0), 0)
    }));
}

function renderContratosVencimento5Meses() {
    const tbody = document.getElementById('contratos-5meses-body');
    if (!tbody) return;

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const limite = new Date(today);
    limite.setMonth(limite.getMonth() + CONTRATOS_VENCIMENTO_JANELA_MESES);

    const items = contractsList
        .filter(c => c.vencimentoDate && c.vencimentoDate >= today && c.vencimentoDate <= limite)
        .sort((a, b) => a.vencimentoDate - b.vencimentoDate);

    tbody.innerHTML = items.map(c => `
        <tr>
            <td class="col-contrato-forn" data-label="Fornecedor / Objeto">${escapeHtml(c.fornecedor)}</td>
            <td class="col-contrato-venc" data-label="Vencimento">${escapeHtml(c.vencimentoStr)}</td>
            <td class="col-contrato-tipo" data-label="Tipo de Contratação">${escapeHtml(c.tipoContratacao)}</td>
            <td class="col-contrato-resp" data-label="Responsável">${escapeHtml(c.responsavel)}</td>
        </tr>
    `).join('') || `<tr><td colspan="4" style="text-align:center; padding:24px;">Nenhum contrato com vencimento nos próximos ${CONTRATOS_VENCIMENTO_JANELA_MESES} meses.</td></tr>`;
}

function renderContratosDesvioTable() {
    const tbody = document.getElementById('contratos-desvio-body');
    if (!tbody) return;

    // Contratos sem nenhum pagamento no ano (totalGasto = 0) ficam de fora daqui — não é
    // "desvio", é pagamento que ainda nem começou (ver renderContratosPagamentosFuturos).
    const comOrcamento = contractsList
        .filter(c => c.totalPrevisto > 0 && c.totalGasto > 0)
        .map(c => {
            const desvio = c.totalGasto - c.totalPrevisto;
            const desvioPerc = desvio / c.totalPrevisto * 100;
            return { ...c, desvio, desvioPerc };
        })
        .sort((a, b) => Math.abs(b.desvioPerc) - Math.abs(a.desvioPerc));

    tbody.innerHTML = comOrcamento.map(c => {
        const cls = c.desvio > 0 ? 'desvio-acima' : (c.desvio < 0 ? 'desvio-abaixo' : 'desvio-neutro');
        const sinal = c.desvio > 0 ? '+' : '';
        return `
        <tr>
            <td class="col-contrato-forn" data-label="Fornecedor / Objeto">${escapeHtml(c.fornecedor)}</td>
            <td class="col-contrato-valor" data-label="Total Previsto">${formatCurrencyBRL(c.totalPrevisto)}</td>
            <td class="col-contrato-valor" data-label="Total Gasto">${formatCurrencyBRL(c.totalGasto)}</td>
            <td style="text-align:center;" data-label="Desvio"><span class="badge-desvio ${cls}">${sinal}${formatCurrencyBRL(c.desvio)} (${sinal}${c.desvioPerc.toFixed(0)}%)</span></td>
            <td class="col-contrato-resp" data-label="Responsável">${escapeHtml(c.responsavel)}</td>
        </tr>`;
    }).join('') || '<tr><td colspan="5" style="text-align:center; padding:24px;">Sem dados de orçamento disponíveis.</td></tr>';
}

// Contratos orçados para o ano mas sem nenhum pagamento lançado ainda — pagamentos futuros,
// não desvio orçamentário (ainda não dá pra comparar previsto x gasto quando o gasto é 0).
function renderContratosPagamentosFuturos() {
    const tbody = document.getElementById('contratos-futuros-body');
    if (!tbody) return;

    const futuros = contractsList
        .filter(c => c.totalPrevisto > 0 && c.totalGasto === 0)
        .sort((a, b) => {
            if (!a.vencimentoDate && !b.vencimentoDate) return 0;
            if (!a.vencimentoDate) return 1;
            if (!b.vencimentoDate) return -1;
            return a.vencimentoDate - b.vencimentoDate;
        });

    tbody.innerHTML = futuros.map(c => `
        <tr>
            <td class="col-contrato-forn" data-label="Fornecedor / Objeto">${escapeHtml(c.fornecedor)}</td>
            <td class="col-contrato-venc" data-label="Vencimento">${escapeHtml(c.vencimentoStr) || '-'}</td>
            <td class="col-contrato-valor" data-label="Total Previsto (Ano)">${formatCurrencyBRL(c.totalPrevisto)}</td>
            <td class="col-contrato-resp" data-label="Responsável">${escapeHtml(c.responsavel)}</td>
        </tr>
    `).join('') || '<tr><td colspan="4" style="text-align:center; padding:24px;">Nenhum contrato com pagamento futuro pendente.</td></tr>';
}

// Grupo "Custos Adicionais Previstos" (só existe nas abas de previsão): fica separado, no fim de
// Indicadores Gestão, apenas com o total geral previsto e gasto (sem totais por mês). Não entra
// nos totais do orçamento nem nos gráficos, pois ainda não se sabe se será incluído.
function renderContratosExtras() {
    const card = document.getElementById('contratos-extras-grupo');
    const tbody = document.getElementById('contratos-extras-body');
    if (!card || !tbody) return;

    card.style.display = contractsExtras.length > 0 ? '' : 'none';
    if (contractsExtras.length === 0) {
        tbody.innerHTML = '';
        return;
    }

    const totalPrevisto = contractsExtras.reduce((acc, e) => acc + e.totalPrevisto, 0);
    const totalGasto = contractsExtras.reduce((acc, e) => acc + e.totalGasto, 0);

    tbody.innerHTML = contractsExtras.map(e => `
        <tr>
            <td class="col-contrato-forn" data-label="Fornecedor / Objeto">${escapeHtml(e.fornecedor)}</td>
            <td class="col-contrato-tipo" data-label="Periodicidade">${escapeHtml(e.periodicidade)}</td>
            <td class="col-contrato-valor" data-label="Total Previsto">${formatCurrencyBRL(e.totalPrevisto)}</td>
            <td class="col-contrato-valor" data-label="Total Gasto">${formatCurrencyBRL(e.totalGasto)}</td>
        </tr>`).join('') + `
        <tr class="row-contrato-extras-total">
            <td class="col-contrato-forn" data-label="Total">Total Custos Adicionais Previstos</td>
            <td class="col-contrato-tipo"></td>
            <td class="col-contrato-valor" data-label="Total Previsto">${formatCurrencyBRL(totalPrevisto)}</td>
            <td class="col-contrato-valor" data-label="Total Gasto">${formatCurrencyBRL(totalGasto)}</td>
        </tr>`;
}

// Soma Previsto/Gasto de Janeiro até o índice de mês informado (inclusive), somando todos os contratos.
function getContratosAcumuladoAteMes(mesIdx) {
    return contractsList.reduce((acc, c) => {
        const parcial = c.monthly.slice(0, mesIdx + 1).reduce((a, m) => ({ previsto: a.previsto + m.previsto, gasto: a.gasto + m.gasto }), { previsto: 0, gasto: 0 });
        return { previsto: acc.previsto + parcial.previsto, gasto: acc.gasto + parcial.gasto };
    }, { previsto: 0, gasto: 0 });
}

// Cards "Total Previsto/Gasto até o mês anterior" — sempre relativos ao mês anterior ao mês
// corrente (calendário real), não ao mês selecionado no combo do gráfico logo abaixo.
function renderContratosKpiMesAnterior() {
    const valPrevistoEl = document.getElementById('contratos-total-previsto-mes-ant');
    const valGastoEl = document.getElementById('contratos-total-gasto-mes-ant');
    const valEconomizadoEl = document.getElementById('contratos-valor-economizado');
    if (!valPrevistoEl || !valGastoEl) return;

    const titlePrevistoEl = document.getElementById('contratos-total-previsto-mes-ant-title');
    const titleGastoEl = document.getElementById('contratos-total-gasto-mes-ant-title');
    const mesAnteriorIdx = getContratosMesReferencia() - 1; // -1 = janeiro (ou ano futuro), sem mês anterior no ano

    if (mesAnteriorIdx < 0) {
        if (titlePrevistoEl) titlePrevistoEl.innerText = 'Total Previsto (até o mês anterior)';
        if (titleGastoEl) titleGastoEl.innerText = 'Total Gasto (até o mês anterior)';
        valPrevistoEl.innerText = '—';
        valGastoEl.innerText = '—';
        if (valEconomizadoEl) {
            valEconomizadoEl.innerText = '—';
            valEconomizadoEl.style.color = 'var(--gray-600)';
        }
        return;
    }

    const mesNome = MONTHS_BR[mesAnteriorIdx];
    if (titlePrevistoEl) titlePrevistoEl.innerText = `Total Previsto (até ${mesNome})`;
    if (titleGastoEl) titleGastoEl.innerText = `Total Gasto (até ${mesNome})`;

    const acumulado = getContratosAcumuladoAteMes(mesAnteriorIdx);
    valPrevistoEl.innerText = formatCurrencyBRL(acumulado.previsto);
    valGastoEl.innerText = formatCurrencyBRL(acumulado.gasto);

    if (valEconomizadoEl) {
        const economizado = acumulado.previsto - acumulado.gasto;
        valEconomizadoEl.innerText = formatCurrencyBRL(economizado);
        valEconomizadoEl.style.color = economizado >= 0 ? 'var(--color-success)' : 'var(--color-danger)';
    }
}

// Combo do gráfico de acumulado: meses de Janeiro até o mês corrente. Preserva a seleção do
// usuário entre atualizações de dados, contanto que ainda seja um mês válido.
function populateContratosAcumuladoMesSelect() {
    const select = document.getElementById('select-mes-contratos-acumulado');
    if (!select) return;

    const mesReferencia = getContratosMesReferencia(); // 0 = Janeiro; 12 = ano já encerrado
    const currentMonthIndex = Math.min(mesReferencia, 11);
    const hadOptions = select.options.length > 0;
    const previousValue = select.value;

    select.innerHTML = MONTHS_BR.slice(0, currentMonthIndex + 1)
        .map((mes, idx) => `<option value="${idx}">${mes}</option>`).join('');

    // Padrão: mês anterior ao corrente (ou o próprio Janeiro, se ainda não há mês anterior no ano).
    const defaultIdx = mesReferencia > 0 ? Math.min(mesReferencia - 1, 11) : 0;
    const keepPrevious = hadOptions && previousValue !== '' && Number(previousValue) <= currentMonthIndex;
    select.value = keepPrevious ? previousValue : String(defaultIdx);
}

// Gráfico simples de Previsto x Gasto acumulado até o mês escolhido no combo acima — dinâmico
// porque o combo é regerado a cada carga de dados a partir do mês corrente real.
function renderContratosAcumuladoMesChart() {
    const canvas = document.getElementById('chartContratosAcumuladoMes');
    if (!canvas) return;

    const select = document.getElementById('select-mes-contratos-acumulado');
    const mesIdx = select && select.value !== '' ? Number(select.value) : Math.max(0, Math.min(getContratosMesReferencia() - 1, 11));
    const mesNome = MONTHS_BR[mesIdx];

    const titleEl = document.getElementById('contratos-acumulado-title');
    if (titleEl) titleEl.innerText = `Previsto × Gasto Acumulado até ${mesNome}`;

    const acumulado = getContratosAcumuladoAteMes(mesIdx);

    if (chartContratosAcumuladoMesInstance) chartContratosAcumuladoMesInstance.destroy();

    chartContratosAcumuladoMesInstance = new Chart(canvas, {
        type: 'bar',
        data: {
            labels: [`Até ${mesNome}`],
            datasets: [
                { label: 'Previsto', data: [acumulado.previsto], backgroundColor: '#94a3b8', borderRadius: 4, maxBarThickness: 90 },
                { label: 'Gasto', data: [acumulado.gasto], backgroundColor: '#0284c7', borderRadius: 4, maxBarThickness: 90 }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: true, position: 'top' },
                datalabels: { display: false },
                tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${formatCurrencyBRL(ctx.raw)}` } }
            },
            scales: { y: { beginAtZero: true, ticks: { callback: v => formatCurrencyBRL(v) } } }
        }
    });
}

function buildContratosOrcamentoChart() {
    const canvas = document.getElementById('chartContratosOrcamento');
    if (!canvas) return;
    if (chartContratosOrcamentoInstance) chartContratosOrcamentoInstance.destroy();

    const monthly = getContratosMonthlyTotals();

    const chartTitleEl = document.getElementById('contratos-chart-mensal-title');
    if (chartTitleEl) chartTitleEl.innerText = `Previsto × Gasto por Mês (${getContratosAnoExibido()})`;

    chartContratosOrcamentoInstance = new Chart(canvas, {
        type: 'bar',
        data: {
            labels: monthly.map(m => m.mes.slice(0, 3)),
            datasets: [
                { label: 'Previsto', data: monthly.map(m => m.previsto), backgroundColor: '#94a3b8', borderRadius: 4 },
                { label: 'Gasto', data: monthly.map(m => m.gasto), backgroundColor: '#0284c7', borderRadius: 4 }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: true, position: 'top' },
                datalabels: { display: false },
                tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${formatCurrencyBRL(ctx.raw)}` } }
            },
            scales: { y: { beginAtZero: true, ticks: { callback: v => formatCurrencyBRL(v) } } }
        }
    });
}

function renderContratosIndicadores() {
    if (!document.getElementById('contratos-count-a-vencer')) return;

    const yearNow = getContratosAnoExibido();
    const aVencer = contractsList.filter(c => c.vencimentoDate && c.vencimentoDate.getFullYear() === yearNow);

    const setText = (id, value) => { const el = document.getElementById(id); if (el) el.innerText = value; };

    setText('contratos-count-a-vencer', aVencer.length);
    setText('contratos-count-ativos', contractsList.length);

    // Custos adicionais previstos: card à parte (fora dos totais abaixo), só em anos que os têm.
    const extrasCard = document.getElementById('contratos-extras-card');
    if (extrasCard) {
        extrasCard.style.display = contractsExtras.length > 0 ? '' : 'none';
        setText('contratos-extras-previsto', formatCurrencyBRL(contractsExtras.reduce((acc, e) => acc + e.totalPrevisto, 0)));
        setText('contratos-extras-gasto', 'Gasto: ' + formatCurrencyBRL(contractsExtras.reduce((acc, e) => acc + e.totalGasto, 0)));
    }

    const totalPrevisto = contractsList.reduce((acc, c) => acc + c.totalPrevisto, 0);
    const totalGasto = contractsList.reduce((acc, c) => acc + c.totalGasto, 0);
    const percExecutado = totalPrevisto > 0 ? Math.round((totalGasto / totalPrevisto) * 100) : 0;

    setText('contratos-total-previsto', formatCurrencyBRL(totalPrevisto));
    setText('contratos-total-gasto', formatCurrencyBRL(totalGasto));
    setText('contratos-perc-executado', percExecutado + '%');
    setText('contratos-saldo', formatCurrencyBRL(totalPrevisto - totalGasto));

    renderContratosVencimento5Meses();
    renderContratosExtras();
    renderContratosDesvioTable();
    renderContratosPagamentosFuturos();
    buildContratosOrcamentoChart();
    renderContratosKpiMesAnterior();
    populateContratosAcumuladoMesSelect();
    renderContratosAcumuladoMesChart();
}

// --- Card "Proposta Aprovadas (ano)" ----------------------------------------------------
// Lê a aba "Proposta Comercial" da MESMA planilha de projetos (SPREADSHEET_ID, não a de
// Contratos) e soma a coluna "Valor Venda" (coluna N) — cada linha aprovada recebe esse valor
// só quando a proposta comercial é fechada, então a soma já reflete naturalmente as aprovadas
// (linhas ainda em negociação ficam com a célula vazia, contribuindo 0). Busca independente:
// se falhar, só esse card fica indisponível.

function showPropostaComercialError() {
    const el = document.getElementById('contratos-propostas-aprovadas');
    if (el) el.innerText = '—';
}

function fetchPropostaComercialData() {
    const oldScript = document.getElementById('proposta-comercial-jsonp');
    if (oldScript) oldScript.remove();

    const script = document.createElement('script');
    script.id = 'proposta-comercial-jsonp';
    script.onerror = showPropostaComercialError;
    const antiCache = new Date().getTime();
    script.src = `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/gviz/tq?sheet=${encodeURIComponent('Proposta Comercial')}&tq=select *&nocache=${antiCache}&tqx=responseHandler:handlePropostaComercialResponse`;
    document.body.appendChild(script);
}

function handlePropostaComercialResponse(response) {
    const el = document.getElementById('contratos-propostas-aprovadas');
    if (!el) return;
    if (!response || !response.table) { showPropostaComercialError(); return; }

    const cols = response.table.cols.map(c => normalizeString(c ? c.label : ''));
    const idxValor = (() => {
        const idx = cols.findIndex(c => c === normalizeString('Valor Venda') || c.includes(normalizeString('Valor Venda')));
        return idx !== -1 ? idx : 13; // fallback posicional: coluna N
    })();

    const total = response.table.rows.reduce((acc, row) => {
        if (!row || !row.c) return acc;
        const cell = row.c[idxValor];
        const raw = cell ? (cell.f !== undefined && cell.f !== null ? cell.f : cell.v) : '';
        return acc + parseBrazilianCurrency(raw);
    }, 0);

    el.innerText = formatCurrencyBRL(total);
}
