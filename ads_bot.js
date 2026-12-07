const cron = require('node-cron');
const axios = require('axios');
const { HttpsProxyAgent } = require('https-proxy-agent');

const TELEGRAM_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const PROXY_USER = process.env.PROXY_USER;
const PROXY_PASS = process.env.PROXY_PASS;
const PROXY_URL = process.env.PROXY_URL;
const MY_USER_NO = String(process.env.MY_USER_NO || '319538093');
const MY_NICKNAME = String(process.env.MY_NICKNAME || 'Inversiones-DJS');
const P2P_API_URL = 'https://p2p-api.derwinsan1.workers.dev';

async function obtenerConfigs() {
  try {
    const res = await axios.get(`${P2P_API_URL}/config/alertas`, {
      headers: { 'X-Bridge-Token': process.env.BRIDGE_TOKEN || '' }
    });
    return res.data.data || [];
  } catch (e) {
    console.error('[ADS BOT] Error obteniendo config:', e.message);
    return [];
  }
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function getBinancePayMethod(banco) {
  const map = {
    'Wally': 'Wally Tech',
    'MercantilBankPanama': 'MercantilBankPanama',
    'Mercantil': 'Mercantil',
    'Bancamiga': 'Bancamiga',
    'Zinli': 'Zinli',
    'Global66': 'Global66'
  };
  return map[banco] || banco;
}

async function guardarSnapshotRadar(payload) {
  try {
    await axios.post(`${P2P_API_URL}/radar/snapshot`, payload, {
      headers: {
        'Content-Type': 'application/json',
        'X-Bridge-Token': process.env.BRIDGE_TOKEN || ''
      },
      timeout: 10000
    });
  } catch (e) {
    console.error(`[ADS BOT] Error guardando snapshot radar (${payload.banco}):`, e.message);
  }
}

async function procesarAlerta(config, agent, options = { enviarTelegram: true }) {
  if (!config.activo) return null;

  const isWally = getBinancePayMethod(config.banco).toLowerCase().includes('wally');
  const montoQuery = parseFloat(config.monto) || 10;
  const pagesToFetch = isWally ? 5 : 2;

  const fetchPage = async (page) => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const queryPayTypes = isWally ? [] : [getBinancePayMethod(config.banco)];
        const isVes = (config.fiat || 'USD').toUpperCase() === 'VES';
        const requestBody = {
          page: page, rows: 100,
          payTypes: queryPayTypes,
          countries: isVes ? [] : ['PA', 'VE'],
          publisherType: "merchant",
          asset: 'USDT', fiat: config.fiat || 'USD',
          tradeType: config.trade_type
        };
        if (isVes) {
          requestBody.transAmount = montoQuery;
        }

        const res = await axios.post('https://p2p.binance.com/bapi/c2c/v2/friendly/c2c/adv/search', requestBody, { httpsAgent: agent, timeout: 15000, family: 4 });

        let finalAds = res.data && res.data.data ? res.data.data : [];

        if (isWally) {
          finalAds = finalAds.filter(a => {
            const methods = a.adv.tradeMethods || [];
            return methods.some(m => m.tradeMethodName && String(m.tradeMethodName).toLowerCase().includes('wally'));
          });
        }

        return { data: { data: finalAds } };
      } catch (e) {
        if (attempt === 3) throw e;
        console.log(`[ADS BOT] Fallo de red (Intento ${attempt}/3) en ${config.banco}. Reintentando en 3s...`);
        await new Promise(r => setTimeout(r, 3000));
      }
    }
  };

  try {
    const promises = [];
    for (let i = 1; i <= pagesToFetch; i++) promises.push(fetchPage(i));
    const results = await Promise.all(promises);

    let data = [];
    for (const res of results) data = data.concat(res.data.data || []);

    const minPrice = parseFloat(config.precio_min) || 0;
    const maxPrice = parseFloat(config.precio_max) || 999999;
    const montoUsuario = parseFloat(config.monto) || 10;
    const fiat = (config.fiat || 'USD').toUpperCase();
    const topLimit = fiat === 'VES' ? 15 : 7;

    const esMiAnuncio = (a) =>
      String(a.advertiser?.userNo || '') === MY_USER_NO ||
      String(a.advertiser?.nickName || '').trim() === MY_NICKNAME;

    // 1. Filtra por monto y ordena como Binance: COMPRA (ASC) / VENTA (DESC)
    const libroPorMonto = data
      .filter(a => {
        const minTrans = parseFloat(a.adv.minSingleTransAmount) || 0;
        const maxTrans = parseFloat(a.adv.maxSingleTransAmount) || 999999999;
        return montoUsuario >= minTrans && montoUsuario <= maxTrans;
      })
      .sort((a, b) => {
        if (config.trade_type === 'BUY') {
          return parseFloat(a.adv.price) - parseFloat(b.adv.price);
        }
        return parseFloat(b.adv.price) - parseFloat(a.adv.price);
      });

    // 2. Filtra por rango de precio configurado en la alerta
    const filtrados = libroPorMonto.filter(a => {
      const price = parseFloat(a.adv.price) || 0;
      return price >= minPrice && price <= maxPrice;
    });

    const miPuestoIdx = filtrados.findIndex(esMiAnuncio);
    const miPuestoLibroIdx = libroPorMonto.findIndex(esMiAnuncio);
    const miAdRef = miPuestoIdx !== -1
      ? filtrados[miPuestoIdx]
      : (miPuestoLibroIdx !== -1 ? libroPorMonto[miPuestoLibroIdx] : null);

    const topSlice = filtrados.slice(0, topLimit);
    const topFormatted = topSlice.map((ad, idx) => ({
      puesto: idx + 1,
      price: parseFloat(ad.adv.price),
      merchant: ad.advertiser.nickName,
      surplus: parseFloat(ad.adv.surplusAmount || 0),
      min: parseFloat(ad.adv.minSingleTransAmount || 0),
      max: parseFloat(ad.adv.maxSingleTransAmount || 0),
      es_mio: esMiAnuncio(ad)
    }));

    const snapshotPayload = {
      banco: config.banco,
      trade_type: config.trade_type,
      fiat,
      precio_min: minPrice,
      precio_max: maxPrice,
      monto: montoUsuario,
      mi_puesto: miPuestoIdx !== -1 ? miPuestoIdx + 1 : null,
      mi_puesto_libro: miPuestoLibroIdx !== -1 ? miPuestoLibroIdx + 1 : null,
      mi_precio: miAdRef ? parseFloat(miAdRef.adv.price) : null,
      lider_precio: topFormatted.length > 0 ? topFormatted[0].price : null,
      lider_merchant: topFormatted.length > 0 ? topFormatted[0].merchant : null,
      total_en_rango: filtrados.length,
      top: topFormatted
    };

    await guardarSnapshotRadar(snapshotPayload);

    if (filtrados.length === 0) {
      console.log('[ADS BOT] Sin anuncios en rango (' + config.precio_min + ' - ' + config.precio_max + ') para ' + config.banco + ' (' + fiat + ').');
      return snapshotPayload;
    }
    if (options.enviarTelegram && TELEGRAM_TOKEN && TELEGRAM_CHAT_ID) {
      const decimals = (fiat === 'VES') ? 2 : 3;
      const sym = (fiat === 'VES') ? 'Bs ' : '$';
      const tipoLabel = config.trade_type === 'BUY' ? 'COMPRA' : 'VENTA';
      let mensaje = `<b>ALERTA P2P (${escapeHtml(config.banco)} - ${tipoLabel})</b>\n`;
      mensaje += `Rango: ${sym}${config.precio_min} - ${sym}${config.precio_max} (Monto: ${sym}${config.monto})\n\n`;
      mensaje += `Top ${topSlice.length} en tu rango:\n\n`;

      topSlice.forEach((ad, i) => {
        const price = parseFloat(ad.adv.price).toFixed(decimals);
        const merchant = escapeHtml(ad.advertiser.nickName);
        mensaje += `${i + 1}. ${sym}${price} | ${merchant}\n`;
      });

      if (miPuestoIdx !== -1) {
        const miPrecio = parseFloat(filtrados[miPuestoIdx].adv.price).toFixed(decimals);
        mensaje += `\nTu anuncio (${MY_NICKNAME}) esta en el puesto #${miPuestoIdx + 1} a ${sym}${miPrecio}.`;
      } else {
        mensaje += `\nALERTA: Tu anuncio (${MY_NICKNAME}) no esta en este rango de precio.`;
      }

      try {
        await axios.post(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`, {
          chat_id: TELEGRAM_CHAT_ID,
          text: mensaje,
          parse_mode: 'HTML'
        }, { timeout: 15000 });
        console.log(`[ADS BOT] Alerta enviada (${config.banco} ${config.trade_type === 'BUY' ? 'COMPRA' : 'VENTA'}).`);
      } catch (tgError) {
        console.error(`[ADS BOT] Fallo al enviar a Telegram para ${config.banco}:`, tgError.message);
      }
    }

    return snapshotPayload;
  } catch (error) {
    console.error(`[ADS BOT] Error procesando ${config.banco}:`, error.message);
    return null;
  }
}

async function enviarAnunciosTelegram(options = { enviarTelegram: true }) {
  try {
    if (!PROXY_USER || !PROXY_PASS || !PROXY_URL) {
      console.error('[ADS BOT] Faltan variables de proxy. No se ejecuta.');
      return { ok: false, error: 'Faltan variables de proxy' };
    }

    const configs = await obtenerConfigs();
    if (configs.length === 0) {
      console.log('[ADS BOT] No hay configuraciones guardadas.');
      return { ok: true, escaneados: 0 };
    }

    const proxyUrl = `http://${encodeURIComponent(PROXY_USER)}:${encodeURIComponent(PROXY_PASS)}@${PROXY_URL}`;
    const agent = new HttpsProxyAgent(proxyUrl);

    let escaneados = 0;
    for (const config of configs) {
      if (!config.activo) continue;
      try {
        await procesarAlerta(config, agent, options);
        escaneados++;
      } catch (e) {
        console.error(`[ADS BOT] Error en ${config.banco} ${config.trade_type}:`, e.message);
      }
    }

    console.log(`[ADS BOT] EjecuciÃ³n completada. Alertas procesadas: ${escaneados}`);
    return { ok: true, escaneados };
  } catch (error) {
    console.error('[ADS BOT] Error general:', error.message);
    return { ok: false, error: error.message };
  }
}

cron.schedule('0 6-22/2 * * *', () => {
  console.log('[ADS BOT] Ejecutando Cron...');
  enviarAnunciosTelegram({ enviarTelegram: true });
}, { scheduled: true, timezone: 'America/Caracas' });

module.exports = { enviarAnunciosTelegram };

