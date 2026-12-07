'use strict';

const appName='Over AI Конфигуратор ПК';

async function replyToStart(message, alias, call, {publicUrl,organizationId=1}={}) {
  if (message?.chat?.type !== 'private' || !Number.isSafeInteger(message.chat.id)) return;
  const command = /^\/start(?:@([a-z0-9_]+))?(?:\s|$)/i.exec(message.text || '');
  if (!command || (command[1] && command[1].toLowerCase() !== alias.toLowerCase())) return;
  let menu;
  if(publicUrl){
    const url=new URL(publicUrl);
    url.searchParams.set('organization_id',String(organizationId));
    url.searchParams.set('bot',alias);
    menu={type:'web_app',text:`Открыть ${appName}`,web_app:{url:url.href}};
  }else{
    const chatMenu=await call('getChatMenuButton',{chat_id:message.chat.id});
    menu=chatMenu?.type==='default'?await call('getChatMenuButton',{}):chatMenu;
  }
  if (menu?.type !== 'web_app' || !menu.web_app?.url?.startsWith('https://')) throw Error('launch_button_unavailable');
  await call('sendMessage', {
    chat_id: message.chat.id,
    text: `Откройте ${appName}, чтобы подобрать ПК.`,
    reply_markup: {inline_keyboard: [[{text: menu.text.replace(/\bpc_configurator\b/g,appName), web_app: {url: menu.web_app.url}}]]},
  });
}

async function poll(alias, token, broker=null, organizationId=1) {
  async function directCall(method, data) {
    const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'POST', redirect: 'error', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(data), signal: AbortSignal.timeout(method === 'getUpdates' ? 40000 : 10000),
    });
    const result = await response.json();
    if (!result.ok) throw Object.assign(Error('telegram_api_error'), {status: result.error_code, method});
    return result.result;
  }
  let offset;
  let previousAlias;
  let ready = false;
  for (;;) {
    try {
      const settings=broker?await broker.config(organizationId):null;
      const currentAlias=settings?.bot_username||alias;
      if(settings&&!settings.aliases.includes(currentAlias))throw Error('telegram_bot_unavailable');
      if(previousAlias!==currentAlias){offset=undefined;previousAlias=currentAlias;}
      const call=broker?async(method,data)=>{
        if(method==='getChatMenuButton')return (await broker.call(organizationId,'menu',currentAlias,data)).menu;
        return broker.call(organizationId,'notify',currentAlias,data);
      }:directCall;
      const updates=broker?(await broker.call(organizationId,'poll',currentAlias,{offset})).updates:
        await call('getUpdates',{offset,timeout:25,allowed_updates:['message']});
      if (!ready) {
        console.info('Telegram start handler ready');
        ready = true;
      }
      for (const update of updates) {
        try {
          await replyToStart(update.message,currentAlias,call,{organizationId,publicUrl:settings?.public_url});
        } catch (error) {
          const status=error.telegramStatus||error.status;
          if ((!broker&&error.method!=='sendMessage')||![400,403].includes(status))throw error;
          console.warn('Telegram rejected a start reply',status);
        }
        offset = update.update_id + 1;
      }
    } catch (error) {
      console.warn('Telegram start handler retrying', error.method || 'connection', error.telegramStatus || error.status || '');
      await require('node:timers/promises').setTimeout(5000);
    }
  }
}

if (require.main === module) {
  const alias = process.env.TELEGRAM_START_BOT;
  const bot = JSON.parse(process.env.TELEGRAM_BOTS_JSON || '{}')[alias];
  const broker=require('./telegram-broker.cjs').createTelegramBroker();
  if(!broker&&!bot?.token)throw Error('Telegram start bot is not configured');
  void poll(alias,bot?.token,broker,Number(process.env.TELEGRAM_START_ORGANIZATION_ID||1));
}

module.exports = {replyToStart};
