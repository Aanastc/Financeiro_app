import { aiService, type ParteIA } from "./ai.service";
import { recebimentosDivisaoService } from "./recebimentos-divisao.service";
import { notificacoesService } from "./notificacoes.service";
import { detectarInstituicao, mesmaInstituicao, nomeArquivoIndicaExtrato } from "../utils/instituicoes";
import { lerParcelaDaDescricao } from "../utils/parcelas";
import { supabase } from "./supabase";
import { financeService, gravarMovimentacoes, moedasDasContas } from "./finance.service";
import { moedaService, ehReal, MOEDAS } from "./moeda.service";
import ExcelJS from "exceljs";
import type {
  TipoDocumento,
  StatusProcessamento,
  ExtracaoIAOutput,
  DocumentoImportado,
  DadosContratoEmprestimo,
  DadosRenegociacaoCartao,
  DadosFaturaCartao,
  DadosExtratoBancario,
  DadosComprovantePagamento,
  DadosComprovanteTransferencia,
  NaturezaLancamento,
  ValidacaoTotalFatura,
  CausaDivergenciaFatura
} from "./document-import.types";
import { detectarProdutoInvestimento, ehAplicacaoInvestimento, ehResgateInvestimento } from "../utils/investimentos";
import { dataLocalISO, hojeISO } from "../utils/datas";

/**
 * SERVIÇO DE IMPORTAÇÃO DE DOCUMENTOS FINANCEIROS POR IA
 * 
 * Arquitetura em Camadas:
 * Documento -> Hash (Idempotência) -> IA (Classificação + Extração) 
 * -> Schema Validation -> Business Validation -> Confirmação -> Serviços de Domínio -> Supabase
 */
/** Lê uma linha CSV respeitando aspas ("216,42" é UMA célula). */
function dividirLinhaCsv(linha: string, sep: string): string[] {
  const celulas: string[] = [];
  let atual = "";
  let aspas = false;
  for (let i = 0; i < linha.length; i++) {
    const ch = linha[i];
    if (ch === '"') {
      if (aspas && linha[i + 1] === '"') {
        atual += '"';
        i++;
      } else aspas = !aspas;
    } else if (ch === sep && !aspas) {
      celulas.push(atual);
      atual = "";
    } else atual += ch;
  }
  celulas.push(atual);
  return celulas.map((c) => c.trim());
}

/** "1.234,56" / "- 59,36" / "R$ 10,00" → "1234.56" / "-59.36" / "10.00"; outros textos ficam como estão. */
function numeroBr(celula: string): string {
  const t = celula.replace(/R\$\s*/i, "").replace(/\s+/g, "");
  if (/^-?\d{1,3}(\.\d{3})*,\d{1,2}$/.test(t) || /^-?\d+,\d{1,2}$/.test(t)) return t.replace(/\./g, "").replace(",", ".");
  return celula;
}

/**
 * Normaliza um CSV de banco para a IA: separador ";" e números com ponto decimal,
 * sem aspas. Linhas de cabeçalho/resumo (ex.: "Saldo ;10,00") passam pelo mesmo tratamento.
 */
export function normalizarCsv(texto: string): string {
  const linhas = String(texto || "").replace(/^\uFEFF/, "").split(/\r?\n/);
  const amostra = linhas.filter((l) => l.trim()).slice(0, 15).join("\n");
  const sep = (amostra.match(/;/g) || []).length > (amostra.match(/,/g) || []).length / 2 ? ";" : ",";
  return linhas
    .map((l) => (l.trim() ? dividirLinhaCsv(l, sep).map((c) => numeroBr(c).replace(/;/g, ",")).join(" ; ") : ""))
    .join("\n");
}

export class DocumentImportService {
  /**
   * 1. CALCULAR HASH SHA-256 DO ARQUIVO PARA IDEMPOTÊNCIA
   */
  static async calculateFileHash(file: File): Promise<string> {
    const arrayBuffer = await file.arrayBuffer();
    // Usa a Web Crypto API nativa do navegador
    if (typeof window !== "undefined" && window.crypto && window.crypto.subtle) {
      const hashBuffer = await window.crypto.subtle.digest("SHA-256", arrayBuffer);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      return hashArray.map(b => b.toString(16).padStart(2, "0")).join("");
    }
    // Fallback simples
    return `${file.name}-${file.size}-${file.lastModified}`;
  }

  /**
   * 2. VERIFICAÇÃO DE IDEMPOTÊNCIA NO BANCO
   */
  static async checkIdempotency(usuario_id: string, hash: string): Promise<DocumentoImportado | null> {
    try {
      const { data, error } = await supabase
        .from("documentos_importados")
        .select("*")
        .eq("usuario_id", usuario_id)
        .eq("hash_arquivo", hash)
        .maybeSingle();

      if (error && error.code !== "PGRST116" && error.code !== "42P01") {
        console.warn("Erro ao verificar idempotência:", error);
      }
      return data || null;
    } catch (e) {
      console.warn("Tabela documentos_importados ainda não acessível via REST:", e);
      return null;
    }
  }

  /**
   * 3. REGISTRAR DOCUMENTO NO BANCO (STATUS: PROCESSANDO OU PENDENTE)
   */
  static async createDocumentRecord(params: {
    usuario_id: string;
    nome_arquivo: string;
    hash_arquivo: string;
    tamanho_bytes: number;
    mime_type: string;
    tipo_documento: TipoDocumento;
    status: StatusProcessamento;
  }): Promise<string | null> {
    try {
      // 1. Tenta verificar se já existe documento com este hash
      const { data: existing } = await supabase
        .from("documentos_importados")
        .select("id")
        .eq("usuario_id", params.usuario_id)
        .eq("hash_arquivo", params.hash_arquivo)
        .maybeSingle();

      if (existing) {
        await supabase
          .from("documentos_importados")
          .update({
            status: params.status,
            nome_arquivo: params.nome_arquivo,
            processado_em: null,
            erro: null
          })
          .eq("id", existing.id);
        return existing.id;
      }

      // 2. Insere novo registro
      const { data, error } = await supabase
        .from("documentos_importados")
        .insert([{
          usuario_id: params.usuario_id,
          nome_arquivo: params.nome_arquivo,
          hash_arquivo: params.hash_arquivo,
          tamanho_bytes: params.tamanho_bytes,
          mime_type: params.mime_type,
          tipo_documento: params.tipo_documento,
          status: params.status,
          criado_em: new Date().toISOString()
        }])
        .select("id")
        .single();

      if (error) {
        console.warn("Aviso ao registrar documento_importado:", error?.message || error);
        return null;
      }
      return data?.id || null;
    } catch (e: any) {
      console.warn("Falha silenciosa ao registrar documento no banco:", e?.message || e);
      return null;
    }
  }

  /**
   * 4. ATUALIZAR STATUS E DADOS DO DOCUMENTO IMPORTADO
   */
  static async updateDocumentRecord(
    id: string,
    updates: Partial<DocumentoImportado>
  ): Promise<void> {
    try {
      await supabase
        .from("documentos_importados")
        .update(updates)
        .eq("id", id);
    } catch (e) {
      console.warn("Erro ao atualizar registro de documento:", e);
    }
  }

  /**
   * 5. PREPARAR CONTEÚDO DO ARQUIVO PARA O MODELO MULTIMODAL GEMINI
   */
  static async prepareFileContent(file: File): Promise<{
    isMultimodal: boolean;
    mimeType: string;
    base64Data?: string;
    textContent?: string;
    /** Texto como veio no arquivo (só sem BOM): os leitores fixos de CSV do Nubank leem este */
    textoOriginal?: string;
  }> {
    const name = file.name.toLowerCase();
    const isPdf = name.endsWith(".pdf");
    const isImage = name.endsWith(".png") || name.endsWith(".jpg") || name.endsWith(".jpeg") || name.endsWith(".webp");
    const isCsv = name.endsWith(".csv");
    const isOfx = name.endsWith(".ofx");
    const isExcel = name.endsWith(".xlsx") || name.endsWith(".xls");
    const pareceOfxPorConteudo = (texto: string) => {
      const inicio = texto.slice(0, 2048);
      return /OFXHEADER\s*:/i.test(inicio) || /<OFX>/i.test(inicio);
    };

    if (isPdf || isImage) {
      const base64DataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve(e.target?.result as string);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });

      const base64Data = base64DataUrl.split(",")[1];
      let mimeType = "application/pdf";
      if (isImage) {
        if (name.endsWith(".png")) mimeType = "image/png";
        else if (name.endsWith(".webp")) mimeType = "image/webp";
        else mimeType = "image/jpeg";
      }

      return { isMultimodal: true, mimeType, base64Data };
    }

    if (isCsv || isOfx) {
      const textContent = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve(e.target?.result as string);
        reader.onerror = reject;
        reader.readAsText(file, "UTF-8");
      });
      // CSV: lido aqui (aspas, vírgula decimal) e enviado à IA já sem ambiguidade —
      // antes, "216,42" dentro de um CSV separado por vírgula virava descrição "…,216" + valor 42.
      return {
        isMultimodal: false,
        mimeType: isOfx ? "application/ofx" : "text/csv",
        textContent: isCsv ? normalizarCsv(textContent) : textContent,
        textoOriginal: String(textContent || "").replace(/^﻿/, ""),
      };
    }

    if (isExcel) {
      const workbook = new ExcelJS.Workbook();
      const arrayBuffer = await file.arrayBuffer();
      await workbook.xlsx.load(arrayBuffer);
      const worksheet = workbook.worksheets[0];
      if (!worksheet) throw new Error("A planilha do Excel está vazia.");

      let excelText = "";
      worksheet.eachRow((row, rowNumber) => {
        const rowValues = Array.isArray(row.values)
          ? row.values.slice(1).map(val => val !== null && val !== undefined ? String(val) : "").join(", ")
          : Object.values(row.values || {}).join(", ");
        excelText += `Linha ${rowNumber}: ${rowValues}\n`;
      });

      return { isMultimodal: false, mimeType: "text/plain", textContent: excelText };
    }

    // Alguns bancos (ex.: Banco Inter) ou arquivos renomeados chegam sem a extensão ".ofx"
    if (file.size <= 15 * 1024 * 1024) {
      try {
        const textContent = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = (e) => resolve(e.target?.result as string);
          reader.onerror = reject;
          reader.readAsText(file, "UTF-8");
        });
        if (pareceOfxPorConteudo(textContent)) {
          return {
            isMultimodal: false,
            mimeType: "application/ofx",
            textContent,
            textoOriginal: String(textContent || "").replace(/^\uFEFF/, ""),
          };
        }
      } catch {
        // segue para o erro de formato não suportado
      }
    }

    throw new Error("Formato de arquivo não suportado. Use PDF, Imagem, CSV, OFX ou Excel.");
  }

  /**
   * 6. PROMPT ESTRUTURADO ESPECIALIZADO (SEM SQL, SEM INSERT)
   */
  static getStructuredPrompt(): string {
    return `Você é um motor de extração e classificação de documentos financeiros de altíssima precisão contábil.
Sua única responsabilidade é INTERPRETAR e EXTRAIR dados estruturados do documento fornecido, diferenciando com rigor:
1) Despesa real de consumo (compras no débito, compras no cartão, juros e encargos);
2) Liquidação/pagamento de obrigação (PAGAMENTO_FATURA, PAGAMENTO_DIVIDA);
3) Movimentação patrimonial / fluxo de caixa (TRANSFERENCIA, AJUSTE, APORTE, RESGATE);
4) Dívidas e renegociações (renegociacao_cartao, emprestimo_pessoal);
5) Compras parceladas (ciclo completo X/Y).

É EXPRESSAMENTE PROIBIDO gerar código SQL, comandos INSERT/UPDATE ou instruções de manipulação de banco de dados.
Retorne APENAS um objeto JSON estrito, sem markdown (\`\`\`json), sem textos antes ou depois.

O JSON deve seguir OBRIGATORIAMENTE esta estrutura:
{
  "tipo_documento": "contrato_emprestimo" | "contrato_financiamento" | "renegociacao_cartao" | "fatura_cartao" | "extrato_bancario" | "comprovante_pagamento" | "comprovante_transferencia" | "documento_investimento" | "outros",
  "confianca": 0.95, // float entre 0.00 e 1.00
  "resumo": "Breve resumo legível do documento",
  "dados": { ... }
}

REGRAS DE CLASSIFICAÇÃO E EXTRAÇÃO:

1. SE FOR "contrato_emprestimo" OU "contrato_financiamento":
   - Identifique termos como "Quadro Resumo", "Contrato de Empréstimo", "Termos do Empréstimo", "Valor Financiado", "Cronograma de Parcelas".
   - "dados": {
       "tipo_divida": "emprestimo_pessoal" | "financiamento_veiculo" | "financiamento_imobiliario" | "credito_consignado",
       "descricao": "Empréstimo " + Nome da Instituição,
       "instituicao": "Santander" / "Nubank" / etc,
       "valor_original": number (valor líquido liberado/financiado),
       "valor_total_com_juros": number (soma total a pagar com juros),
       "quantidade_parcelas": number (inteiro, ex: 24),
       "valor_parcela": number (valor de cada prestação),
       "data_contratacao": "YYYY-MM-DD",
       "data_primeira_parcela": "YYYY-MM-DD",
       "taxa_juros_mensal": number (opcional),
       "cet_anual": number (opcional),
       "parcelas": [
         { "numero_parcela": 1, "valor": 550.00, "data_vencimento": "YYYY-MM-DD" }
       ]
     }

2. SE FOR "renegociacao_cartao":
   - Identifique "Detalhes do seu Parcelamento", "Renegociação de Cartão", "Acordo de Fatura", "Saldo Parcelado".
   - REGRA MANDATÓRIA: Renegociação de cartão é DÍVIDA e NÃO despesa de consumo. Não duplique o valor como despesa!
   - "dados": {
       "tipo_divida": "renegociacao_cartao",
       "descricao": "Renegociação Cartão " + Nome do Cartão,
       "instituicao": "Santander" / "Nubank",
       "cartao_nome_ou_final": "Nome ou últimos 4 dígitos",
       "valor_original": number (saldo principal da fatura renegociada),
       "valor_total_com_juros": number (total renegociado a pagar),
       "quantidade_parcelas": number,
       "valor_parcela": number,
       "data_acordo": "YYYY-MM-DD",
       "data_primeira_parcela": "YYYY-MM-DD",
       "fatura_origem_identificador": "Identificador ou mês se visível",
       "parcelas": [
         { "numero_parcela": 1, "valor": 400.00, "data_vencimento": "YYYY-MM-DD" }
       ]
     }

3. SE FOR "fatura_cartao":
   - ATENÇÃO DE CLASSIFICAÇÃO: NÃO CONFUNDA COM EXTRATO DE CONTA BANCÁRIA! Se o documento tiver "Extrato Consolidado", "Conta Corrente", Agência e Conta, ou depósitos e transferências Pix (como extratos do Santander), ele é "extrato_bancario" e NUNCA fatura de cartão!
   - Identifique CSVs com colunas "date, category, title, amount" ou faturas em PDF de cartão com compras, data de vencimento e fechamento.
   - REGRA MANDATÓRIA 1: "Pagamento recebido" NUNCA é RECEITA! É liquidação de fatura ("PAGAMENTO_FATURA"). Coloque em "pagamentos".
   - REGRA MANDATÓRIA 2 (COMPRAS PARCELADAS): Sempre que identificar padrões como "2/10", "5/20", "1/5", "Parcela 2/12", "03/10":
     - Extraia OBRIGATORIAMENTE "parcela_atual": número e "total_parcelas": número.
     - "descricao": Nome LIMPO do estabelecimento (remova o sufixo " - Parcela X/Y" ou " X/Y").
     - "valor": Valor da parcela atual lançado nesta fatura (positivo).
   - REGRA MANDATÓRIA 3: "Limite convertido em saldo na sua conta do Nubank" ou "Pix no crédito" NÃO é despesa de consumo. Identifique no item com categoria "Financiamento / Ajuste de Limite" e sinalize a natureza.
   - REGRA MANDATÓRIA 4 (LINHAS NEGATIVAS, DESCONTOS E CRÉDITO DE RENEGOCIAÇÃO):
     Em CSVs do Nubank e faturas de cartão, valores negativos (com sinal "-", ex: "-2549.22", "-2039.94", "-3695.90", "-78.37", "-21.94") representam CRÉDITOS / PAGAMENTOS / ABATIMENTOS na fatura, e NUNCA compras ou despesas de consumo!
     * "Renegociação de pendências" com valor negativo (ex: "-2549.22", "-2039.94"): é o CRÉDITO do saldo devedor anterior que foi renegociado. Ele NUNCA deve entrar em "itens" como despesa! Coloque em "pagamentos" com valor positivo correspondente!
     * Apenas a linha com valor POSITIVO (ex: "Renegociação de pendências ... 1/3, 1064.07") é a parcela que entra em "itens" com "parcela_atual": 1 e "total_parcelas": 3!
     * "Desconto (NuFinanceira)" ou "Desconto de antecipação": são créditos/descontos, coloque em "pagamentos" e NUNCA em "itens"!
   - "dados": {
       "cartao_nome_ou_final": "Nubank" / "Santander",
       "mes_referencia": "YYYY-MM",
       "data_fechamento": "YYYY-MM-DD",
       "data_vencimento": "YYYY-MM-DD",
       "valor_total": number,
       "itens": [
         {
           "data": "YYYY-MM-DD",
           "descricao": "Nome do estabelecimento limpo (ex: 'Uber *Trip', 'Mercado Livre', 'Limite convertido em saldo')",
           "valor": number (positivo),
           "categoria_sugerida": "Alimentação" | "Transporte" | "Saúde" | "Lazer" | "Educação" | "Assinaturas" | "Moradia" | "Financiamento / Ajuste de Limite" | "Outros",
           "parcela_atual": 2,
           "total_parcelas": 10,
           "terceiro": false
         }
       ],
       "pagamentos": [
         { "data": "YYYY-MM-DD", "descricao": "Pagamento recebido", "valor": number }
       ]
     }

4. SE FOR "extrato_bancario":
   - MOEDA: informe em "dados.moeda" o código ISO da moeda do extrato ("BRL", "CAD", "USD", "EUR"...).
     Extratos do Wise e de bancos estrangeiros trazem a moeda numa coluna (ex.: "Currency") ou no cabeçalho.
     Os valores de "transacoes" devem ficar NA MOEDA DO EXTRATO (não converta para reais).
   - REGRA DE OURO DE CLASSIFICAÇÃO:
     Documentos intitulados "EXTRATO CONSOLIDADO", "EXTRATO DE CONTA CORRENTE", extratos bancários com Agência e Conta (como extratos do Santander, Itaú, Nubank, Inter, Bradesco, BB, Caixa) contendo movimentações de conta (saldo, depósitos, Pix, salário, transferências) SÃO OBRIGATORIAMENTE "extrato_bancario" e NUNCA "fatura_cartao"!
     Mesmo que apareçam linhas como "PAGAMENTO CARTAO CREDITO BCE" ou "CARTAO VISA", isso é apenas o débito na conta para pagar a fatura do cartão ("tipo": "PAGAMENTO_FATURA"), e JAMAIS transforma o documento em uma fatura de cartão!
   - REGRA MANDATÓRIA PARA TRANSFERÊNCIAS PIX (ESPECIALMENTE NO SANTANDER):
     * No extrato Santander e em outros bancos, o nome da pessoa física ou jurídica que enviou ou recebeu o Pix aparece impresso na LINHA LOGO ABAIXO de "PIX RECEBIDO" ou "PIX ENVIADO".
       Exemplo real no Santander:
         "02/02 PIX RECEBIDO"
         "Maria Souza Lima"
         "- 1.110,00"
       Você DEVE OBRIGATORIAMENTE capturar o nome e colocar:
         "descricao": "Pix Recebido: Maria Souza Lima"
         "favorecido": "Maria Souza Lima"
     * TRANSFERÊNCIAS ENTRE CONTAS PRÓPRIAS (DE MIM PRA MIM / MESMA TITULARIDADE):
       Identifique a titular da conta no cabeçalho do extrato (ex: "Prezada Maria" / "Maria Souza Lima").
       Se quem enviou ou recebeu o Pix for o próprio titular ou tiver o mesmo prenome e nome (ex: "Maria Souza Lima", "Maria S Lima", "Maria Souza"):
         "tipo": "TRANSFERENCIA"
         "subtipo": "TRANSFERENCIA_PROPRIA"
         "categoria_sugerida": "Transferência Interna"
         "descricao": "Pix Recebido: Maria Souza Lima"
         "favorecido": "Maria Souza Lima"
       Conversão de moeda dentro do mesmo banco (Wise "To CAD", "Moved", "Converted BRL to CAD") também é
       "TRANSFERENCIA"/"TRANSFERENCIA_PROPRIA", com "valor" na moeda DESTE extrato (ex.: 10 BRL, não 2.50 CAD) e "sentido": "SAIDA".
       Nesse caso informe também "moeda_destino" (ex.: "CAD") e "valor_destino" (ex.: 2.50), quando aparecerem.
     * ATENÇÃO CRÍTICA COM PARENTES / MESMO SOBRENOME:
       Parentes ou familiares que apenas compartilham o sobrenome da família mas têm primeiro nome diferente (ex: "Jose Souza Lima") NÃO SÃO A MESMA PESSOA que a titular!
       Transações com esses parentes são transações com TERCEIROS normais:
         Se Pix Enviado para o parente: "tipo": "DESPESA", "subtipo": null, "categoria_sugerida": "Outros", "favorecido": "Jose Souza Lima"
         Se Pix Recebido do parente: "tipo": "RECEITA", "subtipo": null, "categoria_sugerida": "Pix Recebido", "favorecido": "Jose Souza Lima"
       JAMAIS classifique transações com parentes de prenome diferente como "TRANSFERENCIA_PROPRIA"!
   - REGRA MANDATÓRIA PARA APLICAÇÃO E RESGATE DE INVESTIMENTOS (CDB, RDB, LCI, LCA, Tesouro Direto, poupança, caixinha, cofrinho, fundos):
     - Saída/aporte ("Aplicação CDB", "Aplicação RDB", "Aplic. Poupança", "Caixinha", "Guardar dinheiro", "Tesouro Selic"): "tipo": "APORTE", "subtipo": "APLICACAO_RDB", "categoria_sugerida": "Investimentos". NUNCA classifique como DESPESA de consumo!
     - Entrada/resgate ("Resgate CDB", "Resgate RDB", "Resgate Poupança", "Resgate Caixinha"): "tipo": "RESGATE", "subtipo": "RESGATE_RDB", "categoria_sugerida": "Investimentos". NUNCA classifique como RECEITA operacional!
   - REGRA MANDATÓRIA PARA PAGAMENTO DE FATURA E DIVIDAS:
     - "Pagamento de fatura", "Pagamento cartão", "PAGAMENTO CARTAO CREDITO BCE": "tipo": "PAGAMENTO_FATURA". NUNCA classifique como DESPESA de consumo!
     - "Pagamento de empréstimo", "Pagamento parcela dívida": "tipo": "PAGAMENTO_DIVIDA".
   - "dados": {
       "conta_nome_ou_banco": "Santander" / "Nubank" / "Inter" / "Wise",
       "data_inicio": "YYYY-MM-DD",
       "data_fim": "YYYY-MM-DD",
       "transacoes": [
         {
           "data": "YYYY-MM-DD",
           "descricao": "Nome limpo com pagador/favorecido (ex: 'Pix Recebido: Maria Souza Lima')",
           "valor": number (positivo),
           "tipo": "RECEITA" | "DESPESA" | "TRANSFERENCIA" | "PAGAMENTO_DIVIDA" | "PAGAMENTO_FATURA" | "APORTE" | "RESGATE",
           "categoria_sugerida": "Salário" | "Pix Recebido" | "Transferência Interna" | "Alimentação" | "Transporte" | "Investimentos" | "Cartão de Crédito" | "Impostos e Tarifas" | "Juros e Encargos" | "Tarifas Bancárias" | "Assinaturas" | "Outros",
           "subtipo": "APLICACAO_RDB" | "RESGATE_RDB" | "TRANSFERENCIA_PROPRIA" | "CONVERSAO_LIMITE_CARTAO" | null,
           "sentido": "ENTRADA" | "SAIDA" (o dinheiro entrou ou saiu desta conta? Obrigatório. "+", "received", "recebido" = ENTRADA; "-", "sent", "moved", "To CAD", "Return sent", "enviado", "conversão" = SAIDA),
           "principal": number,
           "rendimento": number,
           "documento_numero": "número do doc se houver",
           "favorecido": "Nome da pessoa ou empresa"
         }
       ]
     }

5. SE FOR "comprovante_pagamento":
   - "dados": {
       "data": "YYYY-MM-DD",
       "valor": number,
       "instituicao": "Banco emissor",
       "descricao": "Favorecido ou título pago",
       "tipo_pagamento_sugerido": "parcela_divida" | "fatura_cartao" | "despesa_geral",
       "identificadores": {
         "codigo_barras": "...",
         "linha_digitavel": "...",
         "autenticacao": "..."
       },
       "divida_ou_parcela_sugerida": "se houver menção no comprovante"
     }

6. SE FOR "comprovante_transferencia":
   - "dados": {
       "data": "YYYY-MM-DD",
       "valor": number,
       "banco_origem": "Banco A",
       "banco_destino": "Banco B",
       "favorecido": "Nome do destinatário",
       "cpf_cnpj": "...",
       "descricao": "Motivo ou descrição do Pix/TED"
     }

7. SE FOR "documento_investimento":
   - "dados": {
       "ativo": "Nome do fundo, CDB, Tesouro Direto ou ação",
       "tipo": "Renda Fixa" | "Fundo" | "Ação" | "CDB",
       "instituicao": "Corretora ou Banco",
       "valor_investido": number,
       "valor_atual": number,
       "data": "YYYY-MM-DD",
       "quantidade": number
     }

DIRETRIZES FUNDAMENTAIS:
- NUNCA invente despesas fictícias.
- Se o documento trouxer compras parceladas (ex: 2/10), o valor da linha é o valor daquela parcela; não multiplique nem invente outras compras.
- Retorne estritamente o JSON sem blocos markdown.`;
  }

  /**
   * Divide uma linha de CSV respeitando aspas duplas (RFC 4180).
   */
  static parseCsvLine(line: string): string[] {
    const result: string[] = [];
    let current = "";
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (char === ',' && !inQuotes) {
        result.push(current.trim());
        current = "";
      } else {
        current += char;
      }
    }
    result.push(current.trim());
    return result;
  }

  /**
   * Converte strings numéricas/monetárias com segurança (ex: "- 2.501,29", "216,42", "42.00").
   */
  static parseCurrencyString(val: string): number {
    if (!val) return 0;
    let clean = val.replace(/["']/g, "").trim();
    clean = clean.replace(/([+-])\s+/g, "$1");
    clean = clean.replace(/R\$\s*/gi, "").trim();

    if (clean.includes(",") && clean.includes(".")) {
      clean = clean.replace(/\./g, "").replace(",", ".");
    } else if (clean.includes(",")) {
      clean = clean.replace(",", ".");
    }
    return parseFloat(clean) || 0;
  }

  /**
   * Parser nativo e determinístico para CSVs do Nubank
   * Garante 100% de precisão nos nomes de favorecidos/pagadores em transferências Pix
   * e classificação exata de RDB / Caixinha sem latência de IA.
   */
  static tryParseNubankCsv(textContent: string): ExtracaoIAOutput | null {
    const lines = textContent.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) return null;

    const header = lines[0].toLowerCase();
    if (!header.includes("data") || !header.includes("valor") || !header.includes("descri")) {
      return null;
    }

    const transacoes: any[] = [];
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      const parts = this.parseCsvLine(line);
      if (parts.length < 4) continue;

      const dataRaw = parts[0].trim();
      const valorRaw = parts[1].trim();
      const ident = parts[2].trim();
      const descRaw = parts.slice(3).join(",").trim();

      let dataIso = dataRaw;
      if (dataRaw.includes("/")) {
        const [d, m, y] = dataRaw.split("/");
        dataIso = d.length === 4 
          ? `${d}-${m.padStart(2, "0")}-${y.padStart(2, "0")}` 
          : `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
      }

      const valorNum = this.parseCurrencyString(valorRaw);
      const isSaida = valorNum < 0;
      const valorAbs = Math.abs(valorNum);

      let descLimpa = descRaw;
      let favorecido = "";
      let tipo: "RECEITA" | "DESPESA" | "INVESTIMENTO" | "TRANSFERENCIA" | "APORTE" | "RESGATE" | "PAGAMENTO_FATURA" = isSaida ? "DESPESA" : "RECEITA";
      let subtipo: string | null = null;
      let categoria = "Outros";

      const matchEnv = descRaw.match(/Transfer[eê]ncia enviada pelo Pix\s*-\s*([^-]+)/i);
      const matchRec = descRaw.match(/Transfer[eê]ncia recebida pelo Pix\s*-\s*([^-]+)/i);

      if (matchEnv && matchEnv[1]) {
        favorecido = matchEnv[1].trim();
        descLimpa = `Pix Enviado: ${favorecido}`;
        tipo = "DESPESA";
        categoria = "Outros";
      } else if (matchRec && matchRec[1]) {
        favorecido = matchRec[1].trim();
        descLimpa = `Pix Recebido: ${favorecido}`;
        tipo = "RECEITA";
        categoria = "Pix Recebido";
      } else if (ehResgateInvestimento(descRaw)) {
        descLimpa = `Resgate ${detectarProdutoInvestimento(descRaw) || "Investimento"}`;
        tipo = "RESGATE";
        subtipo = "RESGATE_RDB";
        categoria = "Investimentos";
      } else if (ehAplicacaoInvestimento(descRaw)) {
        descLimpa = `Aplicação ${detectarProdutoInvestimento(descRaw) || "Investimento"}`;
        tipo = "APORTE";
        subtipo = "APLICACAO_RDB";
        categoria = "Investimentos";
      } else if (/limite\s*convertido/i.test(descRaw)) {
        descLimpa = "Limite convertido em saldo na conta";
        tipo = "TRANSFERENCIA";
        subtipo = "CONVERSAO_LIMITE_CARTAO";
        categoria = "Financiamento / Ajuste de Limite";
      } else if (/compra no d[eé]bito\s*-\s*/i.test(descRaw)) {
        descLimpa = descRaw.replace(/compra no d[eé]bito\s*-\s*/i, "").trim();
        tipo = "DESPESA";
      } else if (/pagamento de fatura/i.test(descRaw)) {
        descLimpa = "Pagamento de Fatura";
        tipo = "PAGAMENTO_FATURA";
        subtipo = "PAGAMENTO_FATURA";
        categoria = "Cartão de Crédito";
      }

      transacoes.push({
        data: dataIso,
        descricao: descLimpa,
        valor: valorAbs,
        tipo,
        subtipo,
        categoria_sugerida: categoria,
        favorecido: favorecido || undefined,
        documento_numero: ident || undefined
      });
    }

    if (transacoes.length === 0) return null;

    return {
      tipo_documento: "extrato_bancario",
      confianca: 1.0,
      resumo: `Extrato Bancário Nubank com ${transacoes.length} lançamentos identificados com os nomes completos dos destinatários/pagadores do Pix.`,
      dados: {
        conta_nome_ou_banco: "Nubank",
        transacoes
      }
    };
  }

  /**
   * Parser nativo e determinístico para CSVs de Fatura de Cartão do Nubank
   * Reconhece o cabeçalho 'date,title,amount' (3 colunas) ou 'date,category,title,amount' (4 colunas)
   * Garante que compras e limites convertidos sejam classificados como Fatura de Cartão (Gasto no Cartão) e NUNCA Entrada na Conta!
   */
  /** Compara dois nomes: exige o mesmo primeiro nome e ao menos mais um nome em comum. */
  static isMesmaPessoa(nomeA: string, nomeB: string): boolean {
    const norm = (s: string) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
    const stop = new Set(["de", "da", "do", "dos", "das", "e"]);
    const partes = (s: string) => norm(s).split(/\s+/).filter(p => p.length >= 2 && !stop.has(p));
    const a = partes(nomeA);
    const b = partes(nomeB);
    if (a.length === 0 || b.length === 0 || a[0] !== b[0]) return false;
    if (a.length === 1 || b.length === 1) return norm(nomeA) === norm(nomeB);
    return b.slice(1).some(p => a.includes(p));
  }

  static tryParseNubankCardCsv(textContent: string): ExtracaoIAOutput | null {
    const lines = textContent.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) return null;

    const header = lines[0].toLowerCase();
    const hasDate = header.includes("date") || header.includes("data");
    const hasTitle = header.includes("title") || header.includes("titulo") || header.includes("título") || header.includes("descri");
    const hasAmount = header.includes("amount") || header.includes("valor");

    // Deve conter data, título/descrição e valor/amount
    if (!hasDate || !hasTitle || !hasAmount) {
      return null;
    }

    // Se tiver "identificador", é o extrato da conta bancária, não fatura de cartão
    if (header.includes("identificador")) {
      return null;
    }

    const hasCategory = header.includes("category") || header.includes("categoria");
    const linhas: Array<{ data: string; titulo: string; valor: number; categoria: string }> = [];

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      const parts = this.parseCsvLine(line);
      if (parts.length < 3) continue;

      let dataRaw = "";
      let categoryRaw = "Outros";
      let titleRaw = "";
      let amountRaw = "";

      if (hasCategory && parts.length >= 4) {
        dataRaw = parts[0].trim();
        categoryRaw = parts[1].trim() || "Outros";
        titleRaw = parts.slice(2, parts.length - 1).join(",").trim();
        amountRaw = parts[parts.length - 1].trim();
      } else {
        // Formato padrão Nubank 3 colunas: date,title,amount
        dataRaw = parts[0].trim();
        titleRaw = parts.slice(1, parts.length - 1).join(",").trim();
        amountRaw = parts[parts.length - 1].trim();
      }

      titleRaw = titleRaw.replace(/^"+|"+$/g, "").trim();
      const amountNum = this.parseCurrencyString(amountRaw);
      if (amountNum === 0) continue;

      let dataIso = dataRaw;
      if (dataRaw.includes("/")) {
        const [d, m, y] = dataRaw.split("/");
        dataIso = d.length === 4 
          ? `${d}-${m.padStart(2, "0")}-${y.padStart(2, "0")}` 
          : `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
      }

      linhas.push({ data: dataIso, titulo: titleRaw, valor: amountNum, categoria: categoryRaw });
    }

    return this.montarFaturaCartao(linhas, { cartao: "Nubank" });
  }

  /**
   * Fatura de cartão em OFX (<CREDITCARDMSGSRSV1>), lida linha a linha, sem IA.
   * No OFX o sinal é o contrário do CSV: compra vem negativa; pagamento e estorno, positivos.
   */
  static tryParseCardOfx(texto: string): ExtracaoIAOutput | null {
    if (!/<CREDITCARDMSGSRSV1>/i.test(texto)) return null;

    const campo = (bloco: string, tag: string) =>
      (bloco.match(new RegExp(`<${tag}>([^<\\r\\n]*)`, "i"))?.[1] || "")
        .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&amp;/gi, "&")
        .trim();

    const linhas = texto.split(/<STMTTRN>/i).slice(1).flatMap((parte) => {
      const bloco = parte.split(/<\/STMTTRN>|<\/BANKTRANLIST>|<LEDGERBAL>/i)[0];
      const d = campo(bloco, "DTPOSTED");
      const valor = -this.parseCurrencyString(campo(bloco, "TRNAMT"));
      if (!/^\d{8}/.test(d) || !valor) return [];
      return [{
        data: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`,
        titulo: campo(bloco, "MEMO") || campo(bloco, "NAME") || "Compra no Cartão",
        valor,
        categoria: "Outros"
      }];
    });

    const saldo = texto.match(/<LEDGERBAL>[\s\S]*?<BALAMT>\s*([-+\d.,]+)/i)?.[1];
    const banco = campo(texto, "ORG");
    return this.montarFaturaCartao(linhas, {
      cartao: detectarInstituicao(banco)?.nome || banco || "Cartão",
      // Saldo negativo = valor devido
      totalInformadoBanco: saldo ? Math.max(0, -this.parseCurrencyString(saldo)) : undefined
    });
  }

  /** Classifica as linhas de uma fatura. `valor` positivo = compra; negativo = pagamento ou crédito. */
  static montarFaturaCartao(
    linhas: Array<{ data: string; titulo: string; valor: number; categoria: string }>,
    opcoes: { cartao: string; totalInformadoBanco?: number }
  ): ExtracaoIAOutput | null {
    const itens: any[] = [];
    const pagamentos: any[] = [];

    for (const { data: dataIso, titulo: titleRaw, valor: amountNum, categoria: categoryRaw } of linhas) {
      const valorOriginal = amountNum;
      const valorFinanceiro = Math.abs(amountNum);
      const sinalOriginal = amountNum >= 0 ? 1 : -1;

      const isPagamento = /pagamento\s*recebido|pagamento\s*de\s*fatura|pagamento\s*cart[aã]o/i.test(titleRaw);
      const isEstorno = /estorno|cr[eé]dito\s*de\s*fatura|desconto\s*\(nufinanceira\)|reembolso/i.test(titleRaw) || (amountNum < 0 && !isPagamento);
      const isLimiteConvertido = /limite\s+convertido/i.test(titleRaw);
      // "n/N" que é data ou período não é parcela (packages/utils/parcelas.ts)
      const parcelaLida = lerParcelaDaDescricao(titleRaw);
      const matchParcelas = parcelaLida ? [parcelaLida.trecho, String(parcelaLida.atual), String(parcelaLida.total)] : null;
      const isParcela = !isPagamento && !isEstorno && Boolean(matchParcelas);
      const isJuros = /juros|multa|encargos|iof/i.test(titleRaw);
      const isTarifa = /tarifa|anuidade/i.test(titleRaw);

      if (isPagamento) {
        pagamentos.push({
          data: dataIso,
          descricao: titleRaw || "Pagamento de Fatura",
          valor: valorFinanceiro,
          valorOriginal,
          valorFinanceiro,
          sinalOriginal,
          natureza: "PAGAMENTO_FATURA" as NaturezaLancamento,
          confianca: 0.99
        });
      } else {
        let natureza: NaturezaLancamento = "COMPRA";
        let catSugerida = categoryRaw;

        if (isEstorno) {
          natureza = "ESTORNO";
          catSugerida = "Estorno / Crédito";
        } else if (isLimiteConvertido) {
          natureza = "LIMITE_CONVERTIDO";
          catSugerida = "Financiamento / Ajuste de Limite";
        } else if (isParcela) {
          natureza = "PARCELA";
        } else if (isJuros) {
          natureza = "JUROS";
          catSugerida = "Encargos Financeiros";
        } else if (isTarifa) {
          natureza = "TARIFA";
          catSugerida = "Tarifas";
        } else if (/renegocia[cç][aã]o/i.test(titleRaw)) {
          catSugerida = "Emprestimo";
        } else if (/uber|99\s*app|transporte/i.test(titleRaw)) {
          catSugerida = "Transporte";
        } else if (/restaurante|ifood|alimenta[cç][aã]o|pora[oõ]/i.test(titleRaw)) {
          catSugerida = "Alimentação";
        } else if (/fiap|teacher|curso|educa[cç][aã]o/i.test(titleRaw)) {
          catSugerida = "Educação";
        }

        const parcelaAtual = matchParcelas ? parseInt(matchParcelas[1]) : 1;
        const totalParcelas = matchParcelas ? parseInt(matchParcelas[2]) : 1;

        itens.push({
          data: dataIso,
          descricao: titleRaw,
          valor: valorFinanceiro,
          valorOriginal,
          valorFinanceiro,
          sinalOriginal,
          natureza,
          confianca: 0.98,
          categoria_sugerida: catSugerida || "Outros",
          parcela_atual: parcelaAtual,
          total_parcelas: totalParcelas,
          terceiro: false
        });
      }
    }

    if (itens.length === 0 && pagamentos.length === 0) return null;

    const validacaoTotais = this.validateInvoiceTotals({
      totalInformadoBanco: opcoes.totalInformadoBanco,
      itens,
      pagamentos
    });
    const avisoTotal = validacaoTotais.bateComBanco ? "" : ` ${validacaoTotais.resumoAuditoria}`;

    return {
      tipo_documento: "fatura_cartao",
      confianca: 1.0,
      resumo: `Fatura de Cartão ${opcoes.cartao} com ${itens.length} lançamentos de fatura e ${pagamentos.length} pagamentos identificados. Total apurado: R$ ${validacaoTotais.totalCalculado.toFixed(2)}.${avisoTotal}`,
      dados: {
        cartao_nome_ou_final: opcoes.cartao,
        valor_total: validacaoTotais.totalCalculado,
        valor_pago: pagamentos.reduce((s, p) => s + p.valor, 0),
        saldo_devedor: Math.max(0, validacaoTotais.totalCalculado - pagamentos.reduce((s, p) => s + p.valor, 0)),
        itens,
        pagamentos,
        validacao_totais: validacaoTotais
      }
    };
  }

  /**
   * 7. VALIDAÇÃO E AUDITORIA DE TOTAIS DA FATURA (REGRA OBRIGATÓRIA)
   * Compara o total informado pelo banco com a soma dos lançamentos interpretados
   */
  static validateInvoiceTotals(params: {
    totalInformadoBanco?: number;
    itens: Array<{
      descricao: string;
      valor: number;
      natureza?: string;
      valorOriginal?: number;
    }>;
    pagamentos?: Array<{
      descricao: string;
      valor: number;
    }>;
  }): ValidacaoTotalFatura {
    const itens = params.itens || [];
    const pagamentos = params.pagamentos || [];

    // 1. Débitos elegíveis (compras, parcelas, juros, tarifas, limites convertidos)
    const charges = itens
      .filter(i => {
        const nat = i.natureza;
        const desc = (i.descricao || "").toLowerCase();
        const isEstorno = nat === "ESTORNO" || desc.includes("estorno") || desc.includes("crédito de fatura") || desc.includes("desconto (nufinanceira)");
        return !isEstorno;
      })
      .reduce((sum, i) => sum + Math.abs(Number(i.valor || 0)), 0);

    // 2. Créditos e estornos
    const credits = itens
      .filter(i => {
        const nat = i.natureza;
        const desc = (i.descricao || "").toLowerCase();
        return nat === "ESTORNO" || desc.includes("estorno") || desc.includes("crédito de fatura") || desc.includes("desconto (nufinanceira)");
      })
      .reduce((sum, i) => sum + Math.abs(Number(i.valor || 0)), 0);

    const totalCalculado = Math.round(Math.max(0, charges - credits) * 100) / 100;
    const totalPagamentos = Math.round(pagamentos.reduce((sum, p) => sum + Math.abs(Number(p.valor || 0)), 0) * 100) / 100;

    const totalInformado = params.totalInformadoBanco !== undefined && params.totalInformadoBanco > 0
      ? params.totalInformadoBanco
      : totalCalculado;

    const diferenca = Math.round((totalInformado - totalCalculado) * 100) / 100;
    const bateComBanco = Math.abs(diferenca) <= 0.05;

    const possiveisCausas: CausaDivergenciaFatura[] = [];

    if (!bateComBanco) {
      if (totalPagamentos > 0) {
        possiveisCausas.push({
          tipo: 'pagamento_identificado',
          descricao: `Foram identificados R$ ${totalPagamentos.toFixed(2)} em pagamentos de fatura que abatem o saldo devedor, mas não aumentam o total de compras.`,
          valor: totalPagamentos
        });
      }

      const limites = itens.filter(i => i.natureza === "LIMITE_CONVERTIDO" || /limite\s+convertido/i.test(i.descricao));
      const totalLimites = limites.reduce((s, l) => s + Math.abs(Number(l.valor || 0)), 0);
      if (totalLimites > 0) {
        possiveisCausas.push({
          tipo: 'operacao_limite',
          descricao: `Operações de 'Limite convertido em saldo' somam R$ ${totalLimites.toFixed(2)} na fatura do cartão.`,
          valor: totalLimites
        });
      }

      if (credits > 0) {
        possiveisCausas.push({
          tipo: 'estorno',
          descricao: `Créditos e estornos de R$ ${credits.toFixed(2)} deduzem do total da fatura.`,
          valor: credits
        });
      }

      if (Math.abs(Math.abs(diferenca) - totalPagamentos) <= 0.05) {
        possiveisCausas.push({
          tipo: 'saldo_anterior',
          descricao: `A diferença de R$ ${Math.abs(diferenca).toFixed(2)} coincide com o total de pagamentos do período.`,
          valor: totalPagamentos
        });
      }
    }

    const resumoAuditoria = bateComBanco
      ? `Total auditado com sucesso (R$ ${totalCalculado.toFixed(2)}).`
      : `Divergência de R$ ${Math.abs(diferenca).toFixed(2)} entre o total informado (R$ ${totalInformado.toFixed(2)}) e a soma apurada dos lançamentos (R$ ${totalCalculado.toFixed(2)}).`;

    return {
      totalInformadoBanco: totalInformado,
      totalCalculado,
      diferenca,
      bateComBanco,
      toleranciaCentavos: 0.05,
      possiveisCausas,
      resumoAuditoria
    };
  }

  /**
   * 7. CHAMAR GEMINI E PROCESSAR RETORNO ESTRUTURADO
   */
  static async extractDocumentWithAI(file: File): Promise<ExtracaoIAOutput> {
    const fileContent = await this.prepareFileContent(file);

    // Atalhos determinísticos e instantâneos para CSVs do Nubank (Cartão e Conta):
    // (leem o CSV ORIGINAL: o normalizado para a IA usa " ; " e eles nunca reconheciam o arquivo,
    // então a fatura ia para a IA e podia virar "extrato de conta")
    const textoCsv = fileContent.textoOriginal || fileContent.textContent;
    if (!fileContent.isMultimodal && textoCsv && /\.csv$/i.test(file.name || "")) {
      const parsedNubankCard = this.tryParseNubankCardCsv(textoCsv);
      if (parsedNubankCard) {
        return parsedNubankCard;
      }
      const parsedNubankAccount = this.tryParseNubankCsv(textoCsv);
      if (parsedNubankAccount) {
        return parsedNubankAccount;
      }
    }

    // Fatura em OFX também é lida direto: a IA errava sinais, estornos e valores
    if (fileContent.mimeType === "application/ofx" && textoCsv) {
      const faturaOfx = this.tryParseCardOfx(textoCsv);
      if (faturaOfx) return faturaOfx;
    }

    const prompt = this.getStructuredPrompt();
    const fileContextPrompt = `${prompt}

[INFORMAÇÕES CRÍTICAS DO ARQUIVO]:
- Nome do arquivo: "${file.name}".
- Se o nome do arquivo indicar extrato (ex: "extrato", "conta_corrente"), este documento É OBRIGATORIAMENTE um "extrato_bancario" e JAMAIS "fatura_cartao". Extraia todas as linhas em "transacoes" com data, descrição, valor e favorecido!
- Capture o titular da conta no cabeçalho em "titular".`;

    const partes: ParteIA[] = fileContent.isMultimodal && fileContent.base64Data
      ? [fileContextPrompt, { inlineData: { data: fileContent.base64Data, mimeType: fileContent.mimeType } }]
      : [fileContextPrompt, `Conteúdo do arquivo (${file.name}):
${fileContent.textContent}`];

    const parsed: any = await aiService.gerarJson("documento", partes);

    const dados = parsed.dados || {};
    let tipo = parsed.tipo_documento || "outros";

    // Se o nome do arquivo indica extrato de conta, NUNCA permitir que seja classificado como fatura_cartao
    const pareceExtrato = nomeArquivoIndicaExtrato(file.name || "");
    // Palavras inteiras: "Doces", "Super Doca" ou "Atacadista" não são DOC/TED de banco
    const temItensBancarios = (dados.itens || []).some((it: any) => /(^|[^\p{L}])(pix|sal[aá]rio|ted|doc|dep[oó]sito|transfer[eê]ncia|rendimento|saldo|resgate|aplica[çc][aã]o)(?![\p{L}])/iu.test(it.descricao || ""));
    
    // OFX diz o que é: <CREDITCARDMSGSRSV1> = fatura de cartão; <BANKMSGSRSV1> = conta
    const textoOfx =
      fileContent.mimeType === "application/ofx" || /\.ofx$/i.test(file.name || "")
        ? String(fileContent.textContent || "")
        : "";
    const ofxDeCartao = /<CREDITCARDMSGSRSV1>/i.test(textoOfx);
    const ofxDeConta = /<BANKMSGSRSV1>/i.test(textoOfx);

    if (tipo === "fatura_cartao" && !ofxDeCartao && (pareceExtrato || temItensBancarios || ofxDeConta)) {
      tipo = "extrato_bancario";
      parsed.tipo_documento = "extrato_bancario";
      if (Array.isArray(dados.itens) && (!dados.transacoes || dados.transacoes.length === 0)) {
        dados.transacoes = dados.itens.map((it: any) => ({
          ...it,
          tipo: (/recebid|sal[aá]rio|dep[oó]sito|resgate|rendimento/i.test(it.descricao || "") || it.tipo === "RECEITA") ? "RECEITA" : "DESPESA"
        }));
      }
      if (Array.isArray(dados.pagamentos) && Array.isArray(dados.transacoes)) {
        dados.pagamentos.forEach((p: any) => {
          dados.transacoes.push({
            ...p,
            tipo: "PAGAMENTO_FATURA",
            categoria_sugerida: "Cartão de Crédito"
          });
        });
      }
    }

    // Pós-processamento de fatura de cartão: remove créditos, estornos e abatimentos de renegociação de 'itens'
    if (tipo === "fatura_cartao" && Array.isArray(dados.itens)) {
      const itensValidos: any[] = [];
      const pagamentos: any[] = Array.isArray(dados.pagamentos) ? dados.pagamentos : [];

      dados.itens.forEach((it: any) => {
        const desc = (it.descricao || "").toLowerCase();
        const rawValor = Number(it.valor) || 0;
        const vlrAbs = Math.abs(rawValor);

        // Verifica se no CSV original essa linha tinha valor negativo
        const isNegativoNoTexto = fileContent.textContent &&
          new RegExp(`[^\n\r]*-[\\s]*${vlrAbs.toFixed(2).replace('.', '[.,]')}`, 'i').test(fileContent.textContent);

        const isAbatimentoRenegociacao = desc.includes("renegociação de pendências") || desc.includes("renegociacao");
        const isDesconto = desc.includes("desconto") && !desc.includes("compra");
        const isPagamentoRecebido = desc.includes("pagamento recebido") || desc.includes("pgto recebido");

        // Estorno/crédito de compra abate a fatura, mas não é pagamento
        const isEstornoCompra = /\bestorno\b|^\s*cr[eé]dito de\b|reembolso/i.test(desc) && !isAbatimentoRenegociacao && !isPagamentoRecebido;
        if (isEstornoCompra) {
          itensValidos.push({ ...it, valor: vlrAbs, natureza: "ESTORNO" });
        } else if (rawValor < 0 || (isAbatimentoRenegociacao && isNegativoNoTexto) || isDesconto || isPagamentoRecebido) {
          pagamentos.push({
            data: it.data,
            descricao: it.descricao,
            valor: vlrAbs
          });
        } else {
          itensValidos.push(it);
        }
      });

      dados.itens = itensValidos;
      dados.pagamentos = pagamentos;
    }

    // Enriquecimento e auto-detecção da instituição financeira (ex: Santander, Nubank, Inter, Wise, etc.)
    if (!dados.instituicao || ["banco", "importado"].includes(String(dados.instituicao).trim().toLowerCase())) {
      const inst = detectarInstituicao(`${file.name || ""} ${dados.descricao || ""} ${dados.conta_nome_ou_banco || ""} ${dados.cartao_nome_ou_final || ""}`);
      if (inst) dados.instituicao = inst.nome;
    }

    // Pós-processamento e garantia de nomes em transações PIX e transferências
    if (tipo === "extrato_bancario" && Array.isArray(dados.transacoes)) {
      dados.transacoes = dados.transacoes.map((t: any) => {
        let desc = (t.descricao || "").trim();
        let fav = (t.favorecido || "").trim();

        // Extrai favorecido de padrões conhecidos de transferências Pix (Nubank / Santander / Itaú / Inter)
        const matchEnv = desc.match(/Transfer[eê]ncia enviada pelo Pix\s*-\s*([^-]+)/i);
        const matchRec = desc.match(/Transfer[eê]ncia recebida pelo Pix\s*-\s*([^-]+)/i);

        if (matchEnv && matchEnv[1]) {
          fav = matchEnv[1].trim();
          desc = `Pix Enviado: ${fav}`;
          t.favorecido = fav;
        } else if (matchRec && matchRec[1]) {
          fav = matchRec[1].trim();
          desc = `Pix Recebido: ${fav}`;
          t.favorecido = fav;
        }

        const isGenerico = !desc || /^(pix|pix recebido|pix enviado|transfer[eê]ncia|transfer[eê]ncia enviada|transfer[eê]ncia enviada pelo pix|transfer[eê]ncia recebida|transfer[eê]ncia recebida pelo pix|ted|doc|compra no d[eé]bito)$/i.test(desc.trim());

        if (fav) {
          if (isGenerico) {
            desc = t.tipo === "RECEITA" ? `Pix Recebido: ${fav}` : `Pix Enviado: ${fav}`;
          } else if (!desc.toLowerCase().includes(fav.toLowerCase())) {
            desc = `${desc} - ${fav}`;
          }
        }

        const descLower = desc.toLowerCase();
        const favLower = fav.toLowerCase();
        const titularNorm = (dados.titular || "").toLowerCase();

        // Mesmo titular = primeiro nome igual + ao menos mais um nome em comum.
        // Parentes que só compartilham o sobrenome (prenome diferente) NÃO são o titular.
        const isNomeTitular = DocumentImportService.isMesmaPessoa(titularNorm, favLower);
        const favDiferenteDoTitular = Boolean(titularNorm && favLower) && !isNomeTitular;

        const isPropria = !favDiferenteDoTitular && (
          isNomeTitular ||
          /mesma\s+titularidade|contas?\s+pr[oó]prias?|entre\s+minhas\s+contas/i.test(descLower) ||
          t.subtipo === "TRANSFERENCIA_PROPRIA"
        );
        const isTerceiroComMesmoSobrenome = favDiferenteDoTitular && (t.subtipo === "TRANSFERENCIA_PROPRIA" || t.tipo === "TRANSFERENCIA");

        let tipoTx = t.tipo;
        let subtipoTx = t.subtipo || null;
        let catSugerida = t.categoria_sugerida;

        if (isPropria) {
          tipoTx = "TRANSFERENCIA";
          subtipoTx = "TRANSFERENCIA_PROPRIA";
          catSugerida = "Transferência Interna";
        } else if (isTerceiroComMesmoSobrenome) {
          tipoTx = (descLower.includes("pix recebido") || t.tipo === "RECEITA") ? "RECEITA" : "DESPESA";
          subtipoTx = null;
          catSugerida = tipoTx === "RECEITA" ? "Pix Recebido" : "Outros";
        } else if (ehAplicacaoInvestimento(desc) || ehResgateInvestimento(desc)) {
          if (ehResgateInvestimento(desc)) {
            tipoTx = "RECEITA";
            subtipoTx = "RESGATE_RDB";
            catSugerida = "Investimentos";
          } else {
            tipoTx = "INVESTIMENTO";
            subtipoTx = "APLICACAO_RDB";
            catSugerida = "Investimentos";
          }
        } else {
          const descUpper = desc.toUpperCase();
          if (
            descUpper.includes("LIQUIDO DE VENCIMENTO") || 
            descUpper.includes("LÍQUIDO DE VENCIMENTO") || 
            descUpper.includes("LIQ. VENCIMENTO") || 
            descUpper.includes("LIQ VENCIMENTO") || 
            descUpper.includes("LIQUIDACAO DE VENCIMENTO") || 
            descUpper.includes("LIQUIDAÇÃO DE VENCIMENTO") || 
            descUpper.includes("IQUIDACAO DE VENCIMENTO") || 
            descUpper.includes("IQUIDAÇÃO DE VENCIMENTO") || 
            descUpper.includes("CREDITO SALARIO") || 
            descUpper.includes("CRÉDITO SALÁRIO") || 
            descUpper.includes("CRED SALARIO") || 
            descUpper.includes("FOLHA DE PAGAMENTO") || 
            descUpper.includes("PROVENTOS") || 
            descUpper.includes("HOLERITE")
          ) {
            tipoTx = "RECEITA";
            subtipoTx = null;
            catSugerida = "Salário";
          } else if (descUpper.includes("IOF") || descUpper.includes("IRRF") || descUpper.includes("IMPOSTO OPERA")) {
            tipoTx = "DESPESA";
            subtipoTx = null;
            catSugerida = "Impostos e Tarifas";
          } else if (descUpper.includes("JUROS SALDO UTILIZADO") || descUpper.includes("LIMITE DA CONTA") || descUpper.includes("CHEQUE ESPECIAL") || descUpper.includes("JUROS UTILIZADO") || descUpper.includes("ENCARGOS CONTA")) {
            tipoTx = "DESPESA";
            subtipoTx = null;
            catSugerida = "Juros e Encargos";
          } else if (descUpper.includes("TARIFA") || descUpper.includes("MANUTENCAO DE CONTA") || descUpper.includes("PACOTE DE SERVICOS")) {
            tipoTx = "DESPESA";
            subtipoTx = null;
            catSugerida = "Tarifas Bancárias";
          } else if (descUpper.includes("PAGAMENTO FATURA") || descUpper.includes("PGTO FATURA") || descUpper.includes("PAGAMENTO CARTAO") || descUpper.includes("PGTO CARTAO")) {
            tipoTx = "PAGAMENTO_FATURA";
            subtipoTx = "PAGAMENTO_FATURA";
            catSugerida = "Cartão de Crédito";
          }
        }

        return {
          ...t,
          tipo: tipoTx,
          subtipo: subtipoTx,
          categoria_sugerida: catSugerida,
          descricao: desc || (tipoTx === "RECEITA" ? "Recebimento / Pix" : tipoTx === "TRANSFERENCIA" ? "Transferência Própria" : "Pagamento / Pix")
        };
      });
    }

    // Normalização defensiva de cronograma de parcelas para empréstimos e renegociações
    if (tipo === "contrato_emprestimo" || tipo === "contrato_financiamento" || tipo === "renegociacao_cartao") {
      const qtd = parseInt(dados.quantidade_parcelas) || 0;
      const vlr = parseFloat(dados.valor_parcela) || 0;
      const hojeStr = hojeISO();
      
      if ((!dados.parcelas || !Array.isArray(dados.parcelas) || dados.parcelas.length === 0) && qtd > 0) {
        const baseDateStr = dados.data_primeira_parcela || dados.data_contratacao || dados.data_acordo || hojeISO();
        const baseDate = new Date(baseDateStr + "T12:00:00");
        dados.parcelas = Array.from({ length: qtd }).map((_, idx) => {
          const d = new Date(baseDate);
          d.setMonth(d.getMonth() + idx);
          const vcto = dataLocalISO(d);
          return {
            numero_parcela: idx + 1,
            valor: vlr > 0 ? vlr : ((dados.valor_original || dados.valor_total_com_juros || 0) / qtd),
            data_vencimento: vcto,
            status: vcto < hojeStr ? "paga" : "pendente"
          };
        });
      } else if (Array.isArray(dados.parcelas)) {
        // Marca status de cada parcela baseado na data atual
        dados.parcelas = dados.parcelas.map((p: any) => ({
          ...p,
          status: p.status || (p.data_vencimento < hojeStr ? "paga" : "pendente")
        }));
      }
    }

    return {
      tipo_documento: tipo,
      confianca: typeof parsed.confianca === "number" ? parsed.confianca : 0.85,
      resumo: parsed.resumo || "Documento financeiro processado",
      dados
    };
  }

  /**
   * 8. VALIDAÇÃO DE SCHEMA ESTRITA (GARANTE COERÊNCIA DOS DADOS)
   */
  static validateSchema(tipo: TipoDocumento, dados: any): { valid: boolean; errors: string[] } {
    const errors: string[] = [];

    if (!dados || typeof dados !== "object") {
      return { valid: false, errors: ["Dados extraídos ausentes ou em formato inválido."] };
    }

    switch (tipo) {
      case "contrato_emprestimo":
      case "contrato_financiamento": {
        const d = dados as DadosContratoEmprestimo;
        if (!d.valor_original || d.valor_original <= 0) {
          if (d.valor_total_com_juros && d.valor_total_com_juros > 0) {
            d.valor_original = d.valor_total_com_juros;
          } else {
            errors.push("Valor do empréstimo inválido ou ausente.");
          }
        }
        if (!d.quantidade_parcelas || d.quantidade_parcelas <= 0) {
          errors.push("Quantidade de parcelas deve ser maior que zero.");
        }
        // Auto-gera se ainda estiver vazio mas houver quantidade
        if ((!d.parcelas || !Array.isArray(d.parcelas) || d.parcelas.length === 0) && d.quantidade_parcelas > 0) {
          const baseDate = new Date((d.data_primeira_parcela || d.data_contratacao || hojeISO()) + "T12:00:00");
          d.parcelas = Array.from({ length: d.quantidade_parcelas }).map((_, idx) => {
            const date = new Date(baseDate);
            date.setMonth(date.getMonth() + idx);
            return {
              numero_parcela: idx + 1,
              valor: d.valor_parcela || ((d.valor_original || 0) / d.quantidade_parcelas),
              data_vencimento: dataLocalISO(date)
            };
          });
        }
        break;
      }

      case "renegociacao_cartao": {
        const d = dados as DadosRenegociacaoCartao;
        if (!d.valor_original && !d.valor_total_com_juros) errors.push("Valor da renegociação ausente.");
        if (!d.quantidade_parcelas || d.quantidade_parcelas <= 0) errors.push("Quantidade de parcelas inválida.");
        if ((!d.parcelas || !Array.isArray(d.parcelas) || d.parcelas.length === 0) && d.quantidade_parcelas > 0) {
          const baseDate = new Date((d.data_primeira_parcela || d.data_acordo || hojeISO()) + "T12:00:00");
          d.parcelas = Array.from({ length: d.quantidade_parcelas }).map((_, idx) => {
            const date = new Date(baseDate);
            date.setMonth(date.getMonth() + idx);
            return {
              numero_parcela: idx + 1,
              valor: d.valor_parcela || ((d.valor_total_com_juros || d.valor_original || 0) / d.quantidade_parcelas),
              data_vencimento: dataLocalISO(date)
            };
          });
        }
        break;
      }

      case "fatura_cartao": {
        const d = dados as DadosFaturaCartao;
        if (!d.itens || !Array.isArray(d.itens)) errors.push("Lista de compras da fatura ausente.");
        break;
      }

      case "extrato_bancario": {
        const d = dados as DadosExtratoBancario;
        if (!d.transacoes || !Array.isArray(d.transacoes)) errors.push("Lista de transações do extrato ausente.");
        break;
      }

      case "comprovante_pagamento": {
        const d = dados as DadosComprovantePagamento;
        if (!d.valor || d.valor <= 0) errors.push("Valor do comprovante de pagamento inválido.");
        if (!d.data) errors.push("Data do pagamento ausente.");
        break;
      }

      case "comprovante_transferencia": {
        const d = dados as DadosComprovanteTransferencia;
        if (!d.valor || d.valor <= 0) errors.push("Valor da transferência inválido.");
        break;
      }
    }

    return {
      valid: errors.length === 0,
      errors
    };
  }

  /**
   * 9. VERIFICAR SE O DOCUMENTO REQUER CONFIRMAÇÃO DO USUÁRIO
   */
  static requiresUserConfirmation(tipo: TipoDocumento, confianca: number): boolean {
    // 1. Operações com impacto de dívida futura SEMPRE requerem confirmação
    if (tipo === "contrato_emprestimo" || tipo === "contrato_financiamento" || tipo === "renegociacao_cartao") {
      return true;
    }
    // 2. Comprovantes de pagamento isolados requerem confirmação de qual obrigação pagar
    if (tipo === "comprovante_pagamento") {
      return true;
    }
    // 3. Qualquer documento com confiança menor que 85% exige confirmação
    if (confianca < 0.85) {
      return true;
    }
    return false;
  }

  /**
   * 10. PERSISTÊNCIA VIA SERVIÇOS DE DOMÍNIO FINANCEIRO (SEM SQL DIRETO)
   */
  static async persistToDomain(params: {
    usuario_id: string;
    tipo_documento: TipoDocumento;
    dados: any;
    documento_importado_id?: string;
    contexto?: {
      conta_id?: string;
      cartao_id?: string;
      fatura_origem_id?: string;
      divida_id?: string;
      parcela_id?: string;
    };
  }): Promise<{ success: boolean; totalItens: number; mensagem: string; detalhes?: any }> {
    const { usuario_id, tipo_documento, dados, documento_importado_id, contexto } = params;

    switch (tipo_documento) {
      // -------------------------------------------------------------
      // CASO A: EMPRÉSTIMO OU FINANCIAMENTO
      // Cria DÍVIDA + PARCELAS_DIVIDA (NÃO CRIA 24 TRANSAÇÕES DE GASTO)
      // -------------------------------------------------------------
      case "contrato_emprestimo":
      case "contrato_financiamento": {
        const emp = dados as DadosContratoEmprestimo;
        const totalParcelas = emp.quantidade_parcelas || emp.parcelas.length || 1;
        const valorOriginal = emp.valor_original || (emp.valor_parcela * totalParcelas);
        const valorAtual = emp.valor_total_com_juros || (emp.valor_parcela * totalParcelas);

        const hojeStr = hojeISO();

        const parcelasParaInserir = (emp.parcelas && emp.parcelas.length > 0)
          ? emp.parcelas.map(p => {
              const isPaga = p.status === "paga" || (!p.status && p.data_vencimento < hojeStr);
              return {
                numero_parcela: p.numero_parcela,
                valor_esperado: p.valor,
                data_vencimento: p.data_vencimento,
                status: isPaga ? "paga" : "pendente"
              };
            })
          : Array.from({ length: totalParcelas }).map((_, idx) => {
              const baseDate = new Date((emp.data_primeira_parcela || emp.data_contratacao || hojeISO()) + "T12:00:00");
              baseDate.setMonth(baseDate.getMonth() + idx);
              const vcto = dataLocalISO(baseDate);
              const isPaga = vcto < hojeStr;
              return {
                numero_parcela: idx + 1,
                valor_esperado: emp.valor_parcela,
                data_vencimento: vcto,
                status: isPaga ? "paga" : "pendente"
              };
            });

        const totalPagas = parcelasParaInserir.filter(p => p.status === "paga").length;
        const todasPagas = totalPagas === parcelasParaInserir.length && parcelasParaInserir.length > 0;

        const novaDivida = {
          tipo: emp.tipo_divida || "emprestimo_pessoal",
          descricao: emp.descricao || `Empréstimo ${emp.instituicao || "Bancário"}`,
          instituicao: emp.instituicao || "Banco",
          valor_original: valorOriginal,
          valor_atual: valorAtual,
          data_contratacao: emp.data_contratacao || hojeISO(),
          status: todasPagas ? "quitada" : "ativa",
          documento_importado_id: documento_importado_id || null
        };

        const dividaCriada = await financeService.addDivida(usuario_id, {
          divida: novaDivida,
          parcelas: parcelasParaInserir
        });

        // Registra automaticamente as parcelas anteriores pagas como despesas contábeis no extrato
        if (totalPagas > 0) {
          try {
            await financeService.sincronizarGastosParcelasPagas(usuario_id, dividaCriada.id, contexto?.conta_id);
          } catch (syncErr) {
            console.warn("Aviso ao sincronizar despesas de parcelas pagas:", syncErr);
          }
        }

        return {
          success: true,
          totalItens: parcelasParaInserir.length,
          mensagem: `Empréstimo cadastrado com sucesso! ${parcelasParaInserir.length} parcelas registradas (${totalPagas} quitadas/anteriores, ${parcelasParaInserir.length - totalPagas} pendentes).`,
          detalhes: { divida_id: dividaCriada.id, pagas: totalPagas, pendentes: parcelasParaInserir.length - totalPagas }
        };
      }

      // -------------------------------------------------------------
      // CASO B: RENEGOCIAÇÃO DE CARTÃO
      // Cria DÍVIDA 'renegociacao_cartao' + PARCELAS + LINK COM FATURA
      // -------------------------------------------------------------
      case "renegociacao_cartao": {
        const reneg = dados as DadosRenegociacaoCartao;
        const totalParcelas = reneg.quantidade_parcelas || reneg.parcelas.length || 1;
        const valorOriginal = reneg.valor_original || (reneg.valor_parcela * totalParcelas);
        const valorAtual = reneg.valor_total_com_juros || (reneg.valor_parcela * totalParcelas);

        // Valida que a fatura de origem pertence ao usuário se fornecida
        let faturaOrigemValida: string | null = null;
        if (contexto?.fatura_origem_id) {
          const { data: faturaCheck } = await supabase
            .from("faturas")
            .select("id")
            .eq("id", contexto.fatura_origem_id)
            .eq("usuario_id", usuario_id)
            .maybeSingle();
          if (faturaCheck) {
            faturaOrigemValida = faturaCheck.id;
          }
        }

        const hojeStr = hojeISO();

        const parcelasParaInserir = (reneg.parcelas && reneg.parcelas.length > 0)
          ? reneg.parcelas.map(p => {
              const isPaga = p.status === "paga" || (!p.status && p.data_vencimento < hojeStr);
              return {
                numero_parcela: p.numero_parcela,
                valor_esperado: p.valor,
                data_vencimento: p.data_vencimento,
                status: isPaga ? "paga" : "pendente"
              };
            })
          : Array.from({ length: totalParcelas }).map((_, idx) => {
              const baseDate = new Date((reneg.data_primeira_parcela || hojeISO()) + "T12:00:00");
              baseDate.setMonth(baseDate.getMonth() + idx);
              const vcto = dataLocalISO(baseDate);
              const isPaga = vcto < hojeStr;
              return {
                numero_parcela: idx + 1,
                valor_esperado: reneg.valor_parcela,
                data_vencimento: vcto,
                status: isPaga ? "paga" : "pendente"
              };
            });

        const totalPagas = parcelasParaInserir.filter(p => p.status === "paga").length;
        const todasPagas = totalPagas === parcelasParaInserir.length && parcelasParaInserir.length > 0;

        const novaDivida = {
          tipo: "renegociacao_cartao",
          descricao: reneg.descricao || `Renegociação ${reneg.instituicao || "Cartão"}`,
          instituicao: reneg.instituicao || "Cartão de Crédito",
          valor_original: valorOriginal,
          valor_atual: valorAtual,
          data_contratacao: reneg.data_acordo || hojeISO(),
          fatura_origem_id: faturaOrigemValida,
          status: todasPagas ? "quitada" : "ativa",
          documento_importado_id: documento_importado_id || null
        };

        const dividaCriada = await financeService.addDivida(usuario_id, {
          divida: novaDivida,
          parcelas: parcelasParaInserir
        });

        if (totalPagas > 0) {
          try {
            await financeService.sincronizarGastosParcelasPagas(usuario_id, dividaCriada.id, contexto?.conta_id);
          } catch (syncErr) {
            console.warn("Aviso ao sincronizar despesas de renegociação paga:", syncErr);
          }
        }

        return {
          success: true,
          totalItens: parcelasParaInserir.length,
          mensagem: `Renegociação registrada com sucesso! ${parcelasParaInserir.length} parcelas (${totalPagas} pagas, ${parcelasParaInserir.length - totalPagas} pendentes).`,
          detalhes: { divida_id: dividaCriada.id, pagas: totalPagas, pendentes: parcelasParaInserir.length - totalPagas }
        };
      }

      // -------------------------------------------------------------
      // CASO C: FATURA DE CARTÃO DE CRÉDITO
      // Compras individuais atreladas ao cartão/fatura (SEM debitar conta!)
      // -------------------------------------------------------------
      case "fatura_cartao": {
        const fatura = dados as DadosFaturaCartao;
        const cartaoId = contexto?.cartao_id;
        if (!cartaoId) {
          throw new Error("É obrigatório selecionar o cartão de crédito associado à fatura.");
        }

        // Valida que o cartão pertence ao mesmo usuário
        const { data: cartaoCheck } = await supabase
          .from("cartoes")
          .select("id, nome, vencimento_dia")
          .eq("id", cartaoId)
          .eq("usuario_id", usuario_id)
          .single();
        if (!cartaoCheck) throw new Error("Cartão não encontrado ou não pertence a este usuário.");

        let importadas = 0;
        for (const item of (fatura.itens || [])) {
          const isLimite = item.natureza === "LIMITE_CONVERTIDO" || /limite\s+convertido/i.test(item.descricao);
          const isRenegociacao = item.natureza === "PARCELA_RENEGOCIACAO" || /renegocia|parcelamento de fatura/i.test(item.descricao);
          
          await financeService.addGasto(usuario_id, {
            descricao: isRenegociacao ? `Renegociação de Cartão (${item.parcela_atual || 1}/${item.total_parcelas || 1})` : item.descricao,
            valor: item.valor,
            valor_ja_dividido: true,
            data: item.data,
            categoria: isLimite ? "Financiamento / Ajuste de Limite" : isRenegociacao ? "Renegociação de Cartão" : (item.categoria_sugerida || "Outros"),
            tipo: isLimite ? "AJUSTE" : "DESPESA",
            considerar_soma: !isRenegociacao, // Parcela de renegociação NÃO infla consumo, pois já é obrigação de dívida
            metodo_pagamento: "Crédito",
            cartao_id: cartaoId,
            parcelas: (item.total_parcelas || 1).toString(),
            parcela_atual: item.parcela_atual || 1,
            total_parcelas: item.total_parcelas || 1,
            terceiro: item.terceiro || false,
            documento_importado_id: documento_importado_id || null
          });

          // Se for renegociação de cartão, garante que exista no painel de DÍVIDAS também
          if (isRenegociacao) {
            try {
              // Procura uma renegociação ativa do mesmo cartão/instituição antes de criar outra
              const { data: dividasExistentes } = await supabase
                .from("dividas")
                .select("id, descricao, instituicao")
                .eq("usuario_id", usuario_id)
                .eq("tipo", "renegociacao_cartao")
                .neq("status", "quitada");

              const existente = (dividasExistentes || []).find(d =>
                (d.descricao || "").toLowerCase().includes((cartaoCheck.nome || "").toLowerCase()) ||
                mesmaInstituicao(`${d.instituicao || ""} ${d.descricao || ""}`, cartaoCheck.nome)
              );

              if (!existente) {
                // Cria a dívida a partir dos próprios dados da parcela importada
                const totalParcelas = Math.max(1, item.total_parcelas || 1);
                const parcelaAtual = Math.min(Math.max(1, item.parcela_atual || 1), totalParcelas);
                const valorParcela = Number(item.valor) || 0;
                const diaVenc = Math.min(Math.max(1, Number(cartaoCheck.vencimento_dia) || 10), 28);
                const [anoItem, mesItem] = (item.data || hojeISO()).split("-").map(Number);
                // mês (0-based) da 1ª parcela = mês da parcela atual - (parcelaAtual - 1)
                const mesPrimeira = (mesItem - 1) - (parcelaAtual - 1);
                const dataParcela = (idx: number) =>
                  new Date(Date.UTC(anoItem, mesPrimeira + idx, diaVenc)).toISOString().split("T")[0];

                const instituicao = detectarInstituicao(cartaoCheck.nome)?.nome || cartaoCheck.nome || null;
                const { data: novaDiv } = await supabase.from("dividas").insert([{
                  usuario_id,
                  tipo: "renegociacao_cartao",
                  descricao: `Renegociação ${cartaoCheck.nome || "Cartão"}`,
                  instituicao,
                  valor_original: Number((valorParcela * totalParcelas).toFixed(2)),
                  valor_atual: Number((valorParcela * (totalParcelas - parcelaAtual + 1)).toFixed(2)),
                  data_contratacao: dataParcela(0),
                  status: "ativa",
                  documento_importado_id: documento_importado_id || null
                }]).select().single();

                if (novaDiv && valorParcela > 0) {
                  const parcelasParaCriar = Array.from({ length: totalParcelas }).map((_, idx) => ({
                    divida_id: novaDiv.id,
                    usuario_id,
                    numero_parcela: idx + 1,
                    valor_esperado: valorParcela,
                    data_vencimento: dataParcela(idx),
                    status: (idx + 1) < parcelaAtual ? "paga" : "pendente"
                  }));
                  await supabase.from("parcelas_divida").insert(parcelasParaCriar);
                }
              }
            } catch (errReneg) {
              console.warn("Aviso ao sincronizar dívida de renegociação do cartão:", errReneg);
            }
          }

          importadas++;
        }

        // Se a fatura continha "Pagamento recebido", registra o pagamento da fatura
        if (fatura.pagamentos && fatura.pagamentos.length > 0) {
          for (const pag of fatura.pagamentos) {
            await financeService.processPagamentoFatura(usuario_id, {
              cartao_id: cartaoId,
              valor: pag.valor,
              data: pag.data,
              descricao: pag.descricao || "Pagamento de Fatura",
              documento_importado_id: documento_importado_id || null
            });
          }
        }

        return {
          success: true,
          totalItens: importadas,
          mensagem: `${importadas} lançamentos de cartão importados com sucesso!`
        };
      }

      // -------------------------------------------------------------
      // CASO D: EXTRATO BANCÁRIO
      // Entradas e Saídas geram transação + movimentação de conta
      // Diferencia consumo real de pagamentos de dívida/fatura e transferências
      // -------------------------------------------------------------
      case "extrato_bancario": {
        const extrato = dados as DadosExtratoBancario;
        const contaId = contexto?.conta_id;
        if (!contaId) {
          throw new Error("É obrigatório selecionar a conta bancária do extrato.");
        }

        // Valida que a conta pertence ao usuário
        const { data: contaCheck } = await supabase
          .from("contas_bancarias")
          .select("id")
          .eq("id", contaId)
          .eq("usuario_id", usuario_id)
          .single();
        if (!contaCheck) throw new Error("Conta bancária não pertence a este usuário.");

        // Moeda do extrato (ex.: saldo em CAD da Wise): a que a IA leu ou a da conta.
        // Cada linha vira reais pela cotação do dia dela (é o que entra em gastos/entradas);
        // a movimentação cai no saldo daquela moeda dentro da conta, no valor exato do extrato.
        const moedaConta = (await moedasDasContas([contaId]))[contaId] || "BRL";
        const lida = String((extrato as any).moeda || "").toUpperCase().trim();
        const moedaExtrato = MOEDAS.some((m) => m.codigo === lida) ? lida : moedaConta;
        for (const t of extrato.transacoes || []) {
          (t as any).moeda_mov = moedaExtrato;
          if (ehReal(moedaExtrato)) continue;
          const original = Number(t.valor);
          const conv = await moedaService.paraReais(original, moedaExtrato, t.data);
          if (!conv) throw new Error(`Não foi possível obter a cotação de ${moedaExtrato} em ${t.data}. Tente de novo em instantes.`);
          (t as any).valor_original = original;
          (t as any).moeda = moedaExtrato;
          (t as any).cotacao = conv.cotacao;
          t.valor = conv.reais;
        }

        // Meta de reserva usada como destino padrão de aplicações/resgates (RDB, caixinha)
        const { data: metasUsuario } = await supabase
          .from("metas")
          .select("id, titulo")
          .eq("usuario_id", usuario_id);
        const metaReservaId =
          (metasUsuario || []).find(m => /reserva(\s+de)?\s+emerg[eê]ncia|caixinha/i.test(m.titulo || ""))?.id ?? null;

        // Contatos para reconhecer Pix recebido de quem divide contas com você
        const { data: contatosUsuario } = await supabase
          .from("contatos")
          .select("id, nome")
          .eq("usuario_id", usuario_id);
        let reconhecidos = 0;
        let abatidos = 0;

        let total = 0;
        for (const t of (extrato.transacoes || [])) {
          const descLower = (t.descricao || "").toLowerCase();
          const isLimite = t.natureza === "LIMITE_CONVERTIDO" || descLower.includes("limite convertido");
          const isPagamentoFatura = t.tipo === "PAGAMENTO_FATURA" || t.natureza === "PAGAMENTO_FATURA" || descLower.includes("pagamento de fatura") || descLower.includes("pgto fatura");
          const isAplicacao = t.tipo === "APORTE" || t.tipo === "INVESTIMENTO" || ehAplicacaoInvestimento(t.descricao || "");
          const isResgate = t.tipo === "RESGATE" || ehResgateInvestimento(t.descricao || "");
          const isTransf = t.tipo === "TRANSFERENCIA" || t.natureza === "TRANSFERENCIA" || /mesma\s+titularidade|contas?\s+pr[oó]prias?/i.test(descLower);

          // Pix recebido de alguém que te deve: reconhece pagamento já registrado ou abate a dívida
          if (t.tipo === "RECEITA" && !isLimite && !isResgate) {
            try {
              const conc = await recebimentosDivisaoService.conciliarPixRecebido(
                usuario_id,
                { descricao: t.descricao || "", valor: t.valor, data: t.data, contaId, documentoImportadoId: documento_importado_id || null },
                { contatos: contatosUsuario || [] },
              );
              if (conc?.resultado === "reconhecido") {
                reconhecidos++;
                continue; // já lançado quando o pagamento foi registrado: não duplica
              }
              if (conc?.resultado === "abatido") {
                abatidos++;
                notificacoesService
                  .criarParaMim({
                    tipo: "pagamento_recebido",
                    titulo: `${conc.contatoNome} te pagou ${Number(t.valor).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}`,
                    mensagem: "Pix reconhecido no extrato e abatido do que essa pessoa te devia.",
                    link: "/devedores",
                  })
                  .catch(() => {});
                total++;
                continue;
              }
            } catch (e) {
              console.warn("[import] Conciliação de recebimento falhou; lançando como receita comum:", e);
            }
          }

          if (t.tipo === "RECEITA" || isLimite) {
            const txTipo = isLimite ? "AJUSTE" : "RECEITA";
            const txCat = isLimite ? "Financiamento / Ajuste de Limite" : (t.categoria_sugerida || "Outros");

            // Mapeia categoria_id existente ou cria uma se necessário
            let catId = null;
            if (txCat) {
              const { data: cat } = await supabase
                .from("categorias")
                .select("id")
                .eq("usuario_id", usuario_id)
                .ilike("nome", txCat.trim())
                .maybeSingle();
              if (cat) {
                catId = cat.id;
              } else {
                const { data: novaCat } = await supabase
                  .from("categorias")
                  .insert([{
                    usuario_id,
                    nome: txCat.trim(),
                    tipo: "RECEITA",
                    ativa: true,
                    cor_hex: "#10B981"
                  }])
                  .select("id")
                  .maybeSingle();
                if (novaCat) catId = novaCat.id;
              }
            }

            const { data: tx, error } = await supabase
              .from("transacoes")
              .insert([{
                usuario_id,
                tipo: txTipo,
                categoria_id: catId,
                descricao: t.descricao,
                valor: t.valor,
                data: t.data,
                conta_id: contaId,
                status: "confirmada",
                documento_importado_id: documento_importado_id || null,
                observacao: `Categoria: ${txCat}`
              }])
              .select().single();

            if (error) {
              console.error("Erro ao inserir transação de receita (import-service):", error);
            }

            if (!error && tx) {
              // Sem a movimentação, a receita é desfeita (não fica fora do saldo) e não conta
              const gravou = !contaId || (await gravarMovimentacoes([{
                usuario_id,
                transacao_id: tx.id,
                conta_id: contaId,
                tipo: "ENTRADA",
                valor: t.valor,
                valor_na_conta: (t as any).valor_original, moeda: (t as any).moeda_mov,
                data: t.data
              }]).then(() => true, (e) => (console.error("Erro ao gravar a entrada na conta:", e), false)));
              if (gravou) total++;
            }
          } else if (isPagamentoFatura) {
            await financeService.processPagamentoFatura(usuario_id, {
              conta_id: contaId,
              valor: t.valor,
              data: t.data,
              descricao: t.descricao || "Pagamento de Fatura",
              documento_importado_id: documento_importado_id || null
            });
            total++;
          } else if (isAplicacao) {
            await financeService.processAporteInvestimento(usuario_id, {
              conta_id: contaId,
              valor: t.valor,
              data: t.data,
              descricao: t.descricao || "Aplicação Financeira",
              meta_id: metaReservaId,
              documento_importado_id: documento_importado_id || null
            });
            total++;
          } else if (isResgate) {
            await financeService.processResgateInvestimento(usuario_id, {
              conta_id: contaId,
              valor: t.valor,
              data: t.data,
              descricao: t.descricao || "Resgate de Investimento",
              meta_id: metaReservaId,
              documento_importado_id: documento_importado_id || null
            });
            total++;
          } else if (isTransf) {
            const { data: tx, error } = await supabase
              .from("transacoes")
              .insert([{
                usuario_id,
                tipo: "TRANSFERENCIA",
                descricao: t.descricao || "Transferência entre contas próprias",
                valor: t.valor,
                data: t.data,
                conta_id: contaId,
                status: "confirmada",
                documento_importado_id: documento_importado_id || null,
                observacao: "Transferência Interna"
              }])
              .select().single();
            if (!error && tx) {
              const gravou = await gravarMovimentacoes([{
                usuario_id,
                transacao_id: tx.id,
                conta_id: contaId,
                tipo: "SAIDA",
                valor: t.valor,
                valor_na_conta: (t as any).valor_original, moeda: (t as any).moeda_mov,
                data: t.data
              }]).then(() => true, (e) => (console.error("Erro ao gravar a transferência na conta:", e), false));
              if (gravou) total++;
            }
          } else {
            await financeService.addGasto(usuario_id, {
              descricao: t.descricao,
              valor: t.valor,
              data: t.data,
              categoria: t.categoria_sugerida || "Outros",
              metodo_pagamento: "Débito",
              conta_id: contaId,
              documento_importado_id: documento_importado_id || null,
              moeda: (t as any).moeda,
              valor_original: (t as any).valor_original,
              cotacao: (t as any).cotacao,
              moeda_mov: (t as any).moeda_mov,
            });
            total++;
          }
        }

        await financeService.syncMetasInvestimentos(usuario_id).catch(() => {});

        const extras = [
          abatidos ? `${abatidos} Pix recebido(s) abatido(s) de quem te devia` : "",
          reconhecidos ? `${reconhecidos} Pix já registrado(s) reconhecido(s), sem duplicar` : "",
        ].filter(Boolean);
        return {
          success: true,
          totalItens: total,
          mensagem: `${total} transações do extrato bancário importadas com sucesso!${extras.length ? ` (${extras.join("; ")})` : ""}`
        };
      }

      // -------------------------------------------------------------
      // CASO E: COMPROVANTE DE PAGAMENTO
      // Realiza a quitação da dívida/parcela se indicada
      // -------------------------------------------------------------
      case "comprovante_pagamento": {
        const comp = dados as DadosComprovantePagamento;
        if (contexto?.parcela_id && contexto?.divida_id && contexto?.conta_id) {
          await financeService.pagarParcelaDivida(
            usuario_id,
            contexto.parcela_id,
            contexto.divida_id,
            comp.valor,
            contexto.conta_id,
            comp.data
          );
          return {
            success: true,
            totalItens: 1,
            mensagem: `Pagamento de R$ ${comp.valor.toFixed(2)} registrado e parcela quitada com sucesso!`
          };
        } else {
          // Lança como transação de despesa comum
          await financeService.addGasto(usuario_id, {
            descricao: comp.descricao || "Pagamento de Comprovante",
            valor: comp.valor,
            data: comp.data,
            categoria: "Outros",
            metodo_pagamento: "Débito",
            conta_id: contexto?.conta_id || null,
            documento_importado_id: documento_importado_id || null
          });
          return {
            success: true,
            totalItens: 1,
            mensagem: `Pagamento de R$ ${comp.valor.toFixed(2)} lançado com sucesso.`
          };
        }
      }

      // -------------------------------------------------------------
      // CASO F: COMPROVANTE DE TRANSFERÊNCIA
      // 1 Transação + 2 Movimentações (ambas do mesmo usuário)
      // -------------------------------------------------------------
      case "comprovante_transferencia": {
        const trans = dados as DadosComprovanteTransferencia;
        const contaOrigem = contexto?.conta_id;
        if (!contaOrigem) throw new Error("Conta bancária de origem é obrigatória para a transferência.");

        // Valida que a conta de origem pertence ao usuário
        const { data: cOrigem } = await supabase
          .from("contas_bancarias")
          .select("id")
          .eq("id", contaOrigem)
          .eq("usuario_id", usuario_id)
          .single();
        if (!cOrigem) throw new Error("Conta de origem não pertence ao usuário.");

        await financeService.addTransacao(usuario_id, {
          tipo: "TRANSFERENCIA",
          descricao: trans.descricao || `Transferência para ${trans.favorecido}`,
          valor: trans.valor,
          data: trans.data,
          conta_id: contaOrigem,
          conta_destino_id: contaOrigem // se não houver outra conta selecionada
        });

        return {
          success: true,
          totalItens: 1,
          mensagem: `Transferência de R$ ${trans.valor.toFixed(2)} registrada com sucesso.`
        };
      }

      default:
        throw new Error(`Tipo de documento '${tipo_documento}' não suportado para persistência automática.`);
    }
  }
}
