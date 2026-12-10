-- De onde veio o rastreio (painel v0.15.0): 'intelipost' ou 'raia' (Portal RD / Conecta Lá). A Intelipost não toca as linhas de outra fonte.
ALTER TABLE rastreio ADD COLUMN fonte TEXT NOT NULL DEFAULT 'intelipost';
