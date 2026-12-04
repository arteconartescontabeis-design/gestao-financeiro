-- ============================================================================
-- Cobrança Pro v2.27.0 — Pix (QR Code e Copia e Cola) por empresa
-- ============================================================================
-- Até a v2.26.0 o Pix das mensagens era fixo no código (V2100_PIX, só da Artecon Artes Contábeis) e as demais empresas saíam
-- sem Pix. Agora cada empresa guarda os dados do próprio recebedor em cob_empresas:
--   pix_chave  — chave Pix já normalizada pelo app (CNPJ/CPF só dígitos, e-mail minúsculo, +55…, chave aleatória)
--   pix_nome   — nome do recebedor do BR Code (até 25 caracteres, ASCII maiúsculo)
--   pix_cidade — cidade do recebedor do BR Code (até 15 caracteres)
-- Regra: os três juntos ou nenhum. Empresa sem Pix cadastrado → mensagem sem Pix (a empresa padrão continua com o Pix fixo
-- do código até cadastrar o próprio). Escrita só pelo diretor (RLS de cob_empresas já existente). Idempotente.
-- Aplicada em 04/12/2026 pelo execute_sql.
-- ============================================================================
alter table public.cob_empresas
  add column if not exists pix_chave  text,
  add column if not exists pix_nome   text,
  add column if not exists pix_cidade text;

do $$ begin
  alter table public.cob_empresas add constraint cob_empresas_pix_ck check (
    (pix_chave is null and pix_nome is null and pix_cidade is null)
    or (pix_chave is not null and pix_nome is not null and pix_cidade is not null
        and char_length(pix_chave) <= 77 and char_length(pix_nome) <= 60 and char_length(pix_cidade) <= 40)
  );
exception when duplicate_object then null; end $$;
