-- Rastreio da Magalu (painel v0.17.0): quando a agência Magalu recebeu o pacote (a Bisturi leva até as 14h).
ALTER TABLE rastreio ADD COLUMN na_agencia_em TEXT;
-- Credencial que gira (refresh token da Magalu). SÓ o coletor lê e grava; nenhuma rota do painel pode ler esta tabela.
CREATE TABLE credenciais (nome TEXT PRIMARY KEY, valor TEXT NOT NULL, atualizado TEXT NOT NULL);
