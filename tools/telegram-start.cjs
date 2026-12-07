'use strict';

const appName='Over AI Конфигуратор ПК';

async function replyToStart(message, alias, call, {publicUrl,organizationId=1,linkManager}={}) {
  if (message?.chat?.type !== 'private' || !Number.isSafeInteger(message.chat.id)) return;
  const command = /^\/start(?:@([a-z0-9_]+))?(?:\s+(\S+))?(?:\s|$)/i.exec(message.text || '');
  if (!command || (command[1] && command[1].toLowerCase() !== alias.toLowerCase())) return;
  if (command[2]?.startsWith('manager_')) {
    if (message.from?.id !== message.chat.id) return;
    const code = /^manager_([a-zA-Z0-9_-]{32})$/.exec(command[2])?.[1];
    const result = code && linkManager ? await linkManager({code,chat_id:message.chat.id}) : null;
    const text = result?.status === 'linked' ? 'Telegram подключён. Сюда будут приходить новые заявки.' :
      result?.status === 'occupied' ? 'Этот Telegram уже подключён к другой учётной записи менеджера.' :
      'Ссылка недействительна. Получите новую в разделе «Заявки» в админке.';
    await call('sendMessage',{chat_id:message.chat.id,text});
    return;
  }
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
      const currentAlias=settings?.bot_username||(settings?.aliases.length===1?settings.aliases[0]:alias);
      if(settings&&!settings.aliases.includes(currentAlias)){
        await require('node:timers/promises').setTimeout(5000);
        continue;
      }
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
          await replyToStart(update.message,currentAlias,call,{organizationId,publicUrl:settings?.public_url,
            linkManager:broker?(data=>broker.call(organizationId,'manager_link',currentAlias,data)):null});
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
