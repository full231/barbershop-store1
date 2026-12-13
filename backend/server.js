require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');

const app = express();
app.use(cors());
app.use(express.json());

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

app.get('/api/produtos', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM produtos WHERE ativo = true ORDER BY id ASC');
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ erro: 'Erro ao buscar produtos' });
  }
});

app.post('/api/cupons/validar', async (req, res) => {
  const { codigo } = req.body;
  try {
    const result = await pool.query(
      'SELECT * FROM cupons WHERE UPPER(codigo) = UPPER($1) AND ativo = true',
      [codigo]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ valido: false, mensagem: 'Cupom inválido ou expirado' });
    }
    res.json({ valido: true, cupom: result.rows[0] });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao validar cupom' });
  }
});

app.post('/api/pedidos', async (req, res) => {
  const { cliente, itens, cupom_codigo } = req.body;
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const clienteRes = await client.query(
      `INSERT INTO clientes (nome, email, telefone)
       VALUES ($1, $2, $3)
       ON CONFLICT (email) DO UPDATE SET nome = EXCLUDED.nome, telefone = EXCLUDED.telefone
       RETURNING id`,
      [cliente.nome, cliente.email, cliente.telefone]
    );
    const clienteId = clienteRes.rows[0].id;

    let subtotal = 0;
    for (const item of itens) {
      const prodRes = await client.query('SELECT preco, estoque FROM produtos WHERE id = $1 FOR UPDATE', [item.produto_id]);
      if (prodRes.rows.length === 0) throw new Error(`Produto ${item.produto_id} não encontrado`);
      
      const produto = prodRes.rows[0];
      if (produto.estoque < item.quantidade) {
        throw new Error(`Estoque insuficiente para o produto ID ${item.produto_id}`);
      }
      subtotal += Number(produto.preco) * item.quantidade;
    }

    let desconto = 0;
    if (cupom_codigo) {
      const cupomRes = await client.query('SELECT percentual_desconto FROM cupons WHERE UPPER(codigo) = UPPER($1) AND ativo = true', [cupom_codigo]);
      if (cupomRes.rows.length > 0) {
        desconto = subtotal * (Number(cupomRes.rows[0].percentual_desconto) / 100);
      }
    }

    const total = subtotal - desconto;

    const pedidoRes = await client.query(
      `INSERT INTO pedidos (cliente_id, subtotal, desconto, total, status)
       VALUES ($1, $2, $3, $4, 'PENDENTE_PAGAMENTO') RETURNING id`,
      [clienteId, subtotal, desconto, total]
    );
    const pedidoId = pedidoRes.rows[0].id;

    for (const item of itens) {
      const prodRes = await client.query('SELECT preco FROM produtos WHERE id = $1', [item.produto_id]);
      const precoUnitario = prodRes.rows[0].preco;

      await client.query(
        `INSERT INTO itens_pedido (pedido_id, produto_id, quantidade, preco_unitario)
         VALUES ($1, $2, $3, $4)`,
        [pedidoId, item.produto_id, item.quantidade, precoUnitario]
      );

      await client.query(
        'UPDATE produtos SET estoque = estoque - $1 WHERE id = $2',
        [item.quantidade, item.produto_id]
      );
    }

    await client.query('COMMIT');
    res.status(201).json({ mensagem: 'Pedido criado com sucesso!', pedido_id: pedidoId, total });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(400).json({ erro: err.message });
  } finally {
    client.release();
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`API BarberShop rodando na porta ${PORT}`));
