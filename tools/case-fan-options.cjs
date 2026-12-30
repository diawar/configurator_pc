'use strict';

const {requiredCaseFans, fansPerUnit, availableFanMounts} = require('./case-airflow.cjs');
const {caseFanHeaderFit} = require('./pc-builder.cjs');
const {coolingConnectionFit} = require('./cooling-connectors.cjs');

const fanCategory = 'Охлаждение для корпусов ПК';
function caseFanOptions(request, fans, enclosure, board, cooler, requestedLight=null) {
  const minimum = requiredCaseFans(enclosure.preinstalledFans, request.purpose);
  if (minimum === null) return [];
  const prefs = request.partPreferences || {};
  const pinned = prefs.skus?.[fanCategory];
  // A confirmed factory kit already covers the lighting request. Keep
  // independently required fans, pinned parts and noise limits intact.
  if(requestedLight){
    const style=require('./case-preferences.cjs');
    if(style.matches(style.enclosure(enclosure),{lighting:requestedLight}))requestedLight=null;
  }
  if (!requestedLight && !minimum && !pinned && !prefs.includeCaseFans && prefs.maxFanNoiseDba === undefined) {
    return [{parts: [], cost: 0, warnings: []}];
  }
  const options = [];
  for (const card of fans) {
    const spec = card.specifications;
    if(requestedLight){
      const lighting=require('./case-preferences.cjs').lights(card.name);
      if(!lighting||requestedLight==='argb'&&lighting!=='argb')continue;
    }
    if (!spec || (pinned && card.skuOver !== pinned)) continue;
    if (prefs.maxFanNoiseDba !== undefined && !(spec.noiseDba > 0 && spec.noiseDba < prefs.maxFanNoiseDba)) continue;
    const motors = fansPerUnit(spec,card.name);
    if (!motors) continue;
    const quantity = Math.ceil(Math.max(1, minimum) / motors);
    const size = Number(String(spec.size || '').match(/\d{2,3}/)?.[0]);
    const price=quantity<=card.stock?card.price:card.largerOffers?.find(offer=>offer.quantity>=quantity)?.price;
    if (price===undefined || !size || availableFanMounts(enclosure, size, cooler?.radiatorSizeMm) < quantity * motors) continue;
    if (caseFanHeaderFit(spec.connector, quantity, board.fanHeaders, board.usb2Headers) !== 'yes') continue;
    const wiring = cooler && coolingConnectionFit(board, cooler, {liquid: !!cooler.radiatorSizeMm, caseFan: spec, quantity});
    if (wiring && (wiring.fit !== 'yes'||wiring.missingLightingHeader&&!pinned)) continue;
    options.push({parts: [{skuOver: card.skuOver, quantity}], cost: price * quantity, warnings: wiring?.warnings || []});
  }
  return options.sort((a,b) => a.cost - b.cost || a.warnings.length - b.warnings.length);
}
module.exports = {caseFanOptions, fanCategory};
