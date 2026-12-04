const cron = require('node-cron');
const https = require('https');

const TELEGRAM_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const WORKER_URL = 'https://p2p-api.derwinsan1.workers.dev';
const BRIDGE_TOKEN = process.env.BRIDGE_TOKEN;

function fetchJson(url, headers = {}) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { resolve({ raw: data }); }
      });
    }).on('error', reject);
  });
}

function postJson(url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const dataString = JSON.stringify(body);
    const req = https.request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(dataString),
        ...headers
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
    req.write(dataString);
    req.end();
  });
}

async function enviarResumenDiario() {
  try {
    console.log('[DAILY SUMMARY] Solicitando resumen diario al Worker...');

    const json = await fetchJson(`${WORKER_URL}/internal/daily-summary`, {
      'X-Bridge-Token': BRIDGE_TOKEN
    });

    if (!json.ok) {
      throw new Error(json.error || 'Error del Worker al consultar daily-summary');
    }

    const act = json.actividad_diaria || {};
    const resUsd = json.resultados_usd || {};
    const ordenes = Number(act.ordenes_completadas || 0);

    let mensaje = `<b>RESUMEN DIARIO P2P (${json.fecha_vet || 'Hoy'})</b>\n\n`;

    if (ordenes === 0 && !json.fifo_cerrado) {
      mensaje += 'Hoy no se registraron ordenes completadas.';
    } else {
      mensaje += '<b>Actividad Operativa:</b>\n';
      mensaje += `- Ordenes completadas: ${ordenes}\n`;
      mensaje += `- Compra USDT: ${Number(act.compra_usdt || 0).toFixed(2)} USDT\n`;
      mensaje += `- Venta USDT: ${Number(act.venta_usdt || 0).toFixed(2)} USDT\n`;
      mensaje += `- Volumen Total: ${Number(act.volumen_total_usdt || 0).toFixed(2)} USDT\n`;
      mensaje += `- Mesa Panama: ${Number(act.volumen_panama_usdt || 0).toFixed(2)} USDT\n`;
      mensaje += `- Mesa Venezuela: ${Number(act.volumen_venezuela_usdt || 0).toFixed(2)} USDT\n\n`;

      if (json.fifo_cerrado) {
        const bruta = Number(resUsd.ganancia_bruta_fifo || 0);
        const fees = Number(resUsd.comisiones_binance || 0);
        const opex = Number(resUsd.opex_diario_prorrateado || 0);
        const neta = Number(resUsd.utilidad_neta_dia || 0);

        mensaje += '<b>Balance FIFO (Cerrado):</b>\n';
        mensaje += `- Ganancia Bruta: $${bruta.toFixed(2)}\n`;
        mensaje += `- Comisiones Binance: -$${fees.toFixed(2)}\n`;
        mensaje += `- OPEX Diario: -$${opex.toFixed(2)}\n`;
        mensaje += '---------------------------\n';
        mensaje += `<b>Utilidad Neta del Dia: $${neta.toFixed(2)}</b>`;
      } else {
        const fees = Number(resUsd.comisiones_binance || 0);
        mensaje += '<b>Balance FIFO:</b> Pendiente de cierre\n';
        mensaje += `- Comisiones acumuladas: -$${fees.toFixed(2)}\n`;
        mensaje += '<i>Ejecuta el cierre FIFO en el portal para calcular la utilidad neta.</i>';
      }
    }

    if (TELEGRAM_TOKEN && TELEGRAM_CHAT_ID) {
      await postJson(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`, {
        chat_id: TELEGRAM_CHAT_ID,
        text: mensaje,
        parse_mode: 'HTML'
      });
      console.log('[DAILY SUMMARY] Resumen enviado a Telegram.');
    } else {
      console.warn('[DAILY SUMMARY] Faltan credenciales de Telegram.');
    }
  } catch (error) {
    console.error('[DAILY SUMMARY] Error:', error.message);
    throw error;
  }
}

// Programado todos los dias a las 11:30 PM hora de Venezuela
cron.schedule('30 23 * * *', () => {
  enviarResumenDiario();
}, {
  timezone: 'America/Caracas'
});

module.exports = { enviarResumenDiario };