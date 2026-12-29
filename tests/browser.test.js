import { test,before,after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { randomBytes,randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import jsQR from 'jsqr';
import JsBarcode from 'jsbarcode';
import QRCode from 'qrcode';
import mongoose from 'mongoose';
import { chromium } from 'playwright';
import { experienceDefaults } from '../src/constants/experience.js';
import { createApp } from '../src/app.js';
import { getConfig } from '../src/config.js';
import { connect,transaction } from '../src/db.js';
import { attachLive } from '../src/live.js';
import { createFirstOwner } from '../src/services/owner-setup.js';
import { quoteItems } from '../src/services/shopping-requests.js';
import { Category,Product,Sale,ShoppingRequest,StoreSettings } from '../src/models.js';
import { addStock } from '../src/inventory.js';

const dbName = 'smartmart360_browser_' + randomUUID().replaceAll('-','');
const base = new URL(process.env.MONGO_TEST_URI || 'mongodb://127.0.0.1:27017/?replicaSet=rs0');
if (base.protocol !== 'mongodb:' || !['127.0.0.1','localhost'].includes(base.hostname)) throw new Error('Browser tests require loopback MongoDB.');
base.pathname = '/' + dbName;
const staff = {email:'owner@browser.test',password:randomBytes(16).toString('hex')};
const customer = {phone:'9891834302',name:'Browser Shopper'};
let browser,server,io,url,testMedia;
before(async () => {
  testMedia=await mkdtemp(path.join(tmpdir(),'smartmart-browser-'));
  const config = getConfig({NODE_ENV:'test',UPLOAD_DIR:testMedia,MONGODB_URI:base.href,JWT_SECRET:randomBytes(36).toString('base64url')});
  await connect(config);
  const user = await createFirstOwner({...staff,name:'Browser Owner',confirmation:staff.password});
  const category = await Category.create({name:'Grocery',nameHi:'किराना',slug:'grocery',icon:'grocery'});
  const product = await Product.create({_id:'65a000000000000000000001',sku:'BROWSER-RICE',name:'Aged Basmati Rice',nameHi:'बासमती चावल',category:category.id,unit:'packet',price:15000,purchasePrice:9000,threshold:2000,modelPath:'/media/models/grocery.glb',modelIllustrative:true,images:['/media/grocery-1.svg','/media/grocery-2.svg']});
  await transaction(async session => {
    const row = await Product.findById(product.id).session(session);
    await addStock(row,{variant:'',quantity:3000},{session,type:'opening',actor:user.id});
  });
  await Product.create({sku:'BROWSER-SPIN',name:'Ordered Bottle Photos',category:category.id,unit:'piece',price:19000,images:['/media/plastic-1.svg'],spinImages:['/media/plastic-1.svg','/media/plastic-2.svg']});
  await StoreSettings.updateOne({key:'store'},{name:'Surya General Store',customerExperience:{...experienceDefaults,mode:'shopping',qrCheckout:true,inactivityMinutes:1}});
  server = http.createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  url = 'http://127.0.0.1:' + server.address().port;
  config.origins.push(url);
  const app = createApp(config);
  server.on('request',app);
  io = attachLive(app,server,config);
  const channel = process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined);
  const executablePath = process.env.BROWSER_EXECUTABLE;
  browser = await chromium.launch({channel:executablePath ? undefined : channel,executablePath,headless:true,args:['--enable-unsafe-swiftshader']});
});
after(async () => {
  await browser?.close();
  if (io) await new Promise(resolve => io.close(resolve));
  else if (server?.listening) await new Promise(resolve => server.close(resolve));
  if (mongoose.connection.readyState === 1 && mongoose.connection.name === dbName) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  if(testMedia&&path.dirname(path.resolve(testMedia))===path.resolve(tmpdir())&&path.basename(testMedia).startsWith('smartmart-browser-'))await rm(testMedia,{recursive:true});
});

const visible = locator => locator.waitFor({state:'visible',timeout:12000});
async function chooseOption(control, name) {
  await control.click();
  const listId = await control.getAttribute('aria-controls');
  assert.ok(listId, 'Dropdown should open its option list');
  await control.page().locator('[id="' + listId + '"]').getByRole('option',{name,exact:true}).click();
}
const capture=(page,name)=>process.env.BROWSER_SCREENSHOT_DIR?page.screenshot({path:process.env.BROWSER_SCREENSHOT_DIR+'/refinement-'+name+'.png'}):Promise.resolve();
async function downloadBill(page,button,name) {
  const [download]=await Promise.all([page.waitForEvent('download'),button.click()]);
  assert.match(download.suggestedFilename(),/\.pdf$/);
  assert.equal(await download.failure(),null);
  if(process.env.BROWSER_SCREENSHOT_DIR)await download.saveAs(path.join(process.env.BROWSER_SCREENSHOT_DIR,name+'.pdf'));
}
async function assertSinglePrintPage(page,name) {
  const path=process.env.BROWSER_SCREENSHOT_DIR?process.env.BROWSER_SCREENSHOT_DIR+'/'+name+'.pdf':undefined;
  const pdf=await page.pdf({path,printBackground:true,preferCSSPageSize:true});
  assert.equal(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length,1);
  assert.ok(pdf.length>5000,'Expected a rendered document instead of a blank page');
  await page.evaluate(()=>globalThis.dispatchEvent(new Event('afterprint')));
}
async function signInWithMobile(scope,{register=false}={}) {
  await scope.getByLabel('Full name',{exact:true}).fill(customer.name);
  await scope.getByLabel('Mobile number',{exact:true}).fill(customer.phone);
  await scope.getByRole('button',{name:register?'Create account':'Sign in',exact:true}).click();
}
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const appNav = page => page.locator('.store-app-nav');
async function staffLink(page, name, group) {
  const sidebar=page.getByRole('navigation',{name:'Staff navigation'});
  const link=sidebar.getByRole('link',{name,exact:true});
  if(group&&!await link.isVisible())await sidebar.locator('summary').filter({hasText:group}).click();
  return link.click();
}
async function openGallery(card, page, name) {
  await card.getByRole('button',{name,exact:true}).click();
  const gallery=page.getByRole('dialog',{name,exact:true});
  await visible(gallery.getByRole('button',{name:'Toggle image zoom'}));
  return gallery;
}
const openAccount = page => appNav(page).getByRole('button',{name:/^(Account|खाता)$/}).click();
const appSignIn = async page => {
  await openAccount(page);
  await page.getByRole('dialog',{name:'Account',exact:true}).getByRole('link',{name:'Sign in',exact:true}).click();
  await visible(page.getByRole('heading',{name:'Customer sign in'}));
  assert.equal(new URL(page.url()).pathname,'/login');
};
const mobileAccount = async (page,signedIn) => {
  await openAccount(page);
  const account=page.getByRole('dialog',{name:'Account',exact:true});
  if(signedIn) await visible(account.getByRole('button',{name:customer.name,exact:true}));
  else await visible(account.getByRole('link',{name:'Sign in',exact:true}));
  await account.getByRole('button',{name:'Close',exact:true}).click();
};

test('premium storefront fits representative widths and Creative Studio exports and saves a product poster',{timeout:90000},async () => {
  const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(url);
    await visible(page.locator('.showroom-hero h1'));
    for (const width of [320, 360, 390, 430, 600, 768, 820, 1024, 1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: width < 640 ? 844 : 768 });
      assert.ok(await noOverflow(page), 'Storefront overflow at ' + width);
      const visual = await page.locator('.showroom-hero img').first().boundingBox();
      assert.ok(visual?.width >= (width < 640 ? 85 : 200), 'Hero artwork should remain prominent at ' + width);
    }
    await page.setViewportSize({ width: 844, height: 390 });
    assert.ok(await noOverflow(page), 'Storefront overflow in phone landscape');
    await page.goto(url + '/admin/creative-studio');
    await page.getByLabel('Email', { exact: true }).fill(staff.email);
    await page.getByLabel('Password', { exact: true }).fill(staff.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await visible(page.getByRole('heading', { name: 'Creative Studio', exact: true }));
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      assert.ok(await noOverflow(page), 'Creative Studio overflow at ' + width);
    }
    await page.getByRole('searchbox', { name: 'Find an existing product' }).fill('Aged Basmati');
    await page.getByRole('button', { name: /Aged Basmati Rice BROWSER-RICE/ }).click();
    await visible(page.getByRole('heading', { name: 'Live preview' }));
    await visible(page.getByText('₹150', { exact: true }));
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download', exact: true }).click()]);
    assert.equal(await download.failure(), null);
    const metadata = await sharp(await download.path()).metadata();
    assert.deepEqual([metadata.width, metadata.height, metadata.format], [1080, 1080, 'png']);
    await page.getByRole('button', { name: 'Save rendered artwork', exact: true }).click();
    await visible(page.getByText('Poster artwork saved to your draft.'));
    await page.getByRole('button', { name: 'Saved designs' }).click();
    await visible(page.getByRole('heading', { name: 'Surya store promotion', exact: true }));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
test('billing pass shows shop contact and opens WhatsApp with the current order',{timeout:60000},async()=>{
  const context=await browser.newContext({viewport:{width:1024,height:768},reducedMotion:'reduce'});
  const page=await context.newPage();
  page.setDefaultTimeout(12000);
  const shopper='Billing Pass Confirmation Shopper';
  try {
    await StoreSettings.updateOne({key:'store'},{$unset:{phone:1,branding:1}});
    await Product.updateOne({sku:'BROWSER-SPIN'},{$set:{mrp:25000}});
    await context.route('https://wa.me/**',route=>route.fulfill({body:'Fixture chat',contentType:'text/plain'}));
    await page.goto(url);
    const addRice=async()=>{
      await page.getByRole('button',{name:/^Product details.*Aged Basmati Rice$/}).click();
      const detail=page.getByRole('dialog',{name:'Aged Basmati Rice'});
      const related=detail.getByRole('region',{name:'Related products'});
      const offer=related.getByRole('button',{name:/Ordered Bottle Photos/});
      await visible(offer.getByText('Save ₹60',{exact:true}));
      await visible(offer.getByText('₹190',{exact:true}));
      await detail.getByRole('button',{name:'Add to bag'}).click();
      await page.getByRole('button',{name:'Shopping bag 1',exact:true}).click();
    };
    const pass=page.getByRole('dialog',{name:'Your shopping pass'});
    const createPass=async()=>{
      await addRice();
      await page.getByRole('button',{name:'Create Billing Pass'}).click();
      await page.getByLabel('Customer full name').fill(shopper);
      await page.getByRole('button',{name:'Create shopping pass'}).click();
      await visible(pass.getByRole('img',{name:/CODE 128 barcode/}));
      return pass.locator('.billing-pass-reference strong').textContent();
    };
    const fallbackReference=await createPass();
    const confirmation=pass.getByRole('region',{name:'Confirm your order'});
    assert.equal(await pass.locator('.billing-pass').getByRole('region',{name:'Confirm your order'}).count(),1);
    const barcode=pass.getByRole('img',{name:/CODE 128 barcode/});
    const firstTheme=await pass.locator('.billing-pass').evaluate(card=>getComputedStyle(card).backgroundColor);
    await page.locator('html').evaluate(node=>node.classList.toggle('dark'));
    const alternateTheme=await pass.locator('.billing-pass').evaluate(card=>getComputedStyle(card).backgroundColor);
    assert.notEqual(alternateTheme,firstTheme,'Billing pass surface should follow the active theme');
    await page.locator('html').evaluate(node=>node.classList.toggle('dark'));
    assert.equal(await pass.locator('.billing-pass-reference strong').textContent(),fallbackReference);
    const title=pass.getByRole('heading',{name:'Billing counter pass',exact:true});
    const referenceLabel=pass.getByText('Order reference',{exact:true});
    const notice=pass.locator('.billing-pass-warning');
    await visible(title);
    await visible(referenceLabel);
    await visible(notice);
    assert.match(await notice.textContent(),/Not for payment.*भुगतान के लिए नहीं/u);
    const layout=await Promise.all([title,barcode,referenceLabel,notice,confirmation].map(element=>element.boundingBox()));
    for(let index=1;index<layout.length;index++) {
      assert.ok(layout[index].y>=layout[index-1].y+layout[index-1].height-1,'Pass content follows the scanning and confirmation order');
    }
    await visible(pass.getByText('Order pass ready',{exact:true}));
    const confirmationLabel=confirmation.getByRole('heading',{name:'Confirm order by'});
    await visible(confirmationLabel);
    await visible(confirmation.getByRole('link',{name:'Call to confirm order'}));
    const labelBox=await confirmationLabel.boundingBox();
    const callBox=await confirmation.getByRole('link',{name:'Call to confirm order'}).boundingBox();
    assert.ok(labelBox.x+labelBox.width<=callBox.x,'Confirmation label should sit to the left of the contact icons');
    const copy=pass.getByRole('button',{name:'Copy reference'});
    assert.equal((await copy.textContent()).trim(),'');
    assert.equal(await copy.locator('svg').count(),1);
    const call=pass.getByRole('link',{name:'Call to confirm order'});
    const share=pass.getByRole('link',{name:'WhatsApp order details'});
    await visible(share);
    const item=pass.locator('.pass-item').filter({hasText:'Aged Basmati Rice'});
    await visible(item.getByText('Qty 1 packet',{exact:true}));
    await visible(item.getByText('₹150 each',{exact:true}));
    await visible(pass.locator('.pass-facts').getByText('Shop mobile',{exact:true}));
    assert.equal(await pass.locator('.pass-facts').getByText('+91 73888 63514',{exact:true}).count(),1);
    assert.doesNotMatch(await item.textContent(),/×/);
    assert.equal((await call.textContent()).trim(),'');
    assert.equal((await share.textContent()).trim(),'');
    assert.equal(await call.getAttribute('href'),'tel:+917388863514');
    const fallbackChat=new URL(await share.getAttribute('href'));
    assert.equal(fallbackChat.pathname,'/917388863514');
    assert.ok(fallbackChat.searchParams.get('text').includes('Customer: '+shopper));
    for(const [width,height] of [[320,640],[390,844],[640,900],[768,1024],[820,1180],[1366,900]]) {
      await page.setViewportSize({width,height});
      assert.ok(await notice.evaluate(line=>line.scrollWidth<=line.clientWidth),`Payment warning should fit at ${width}px`);
      assert.ok((await barcode.boundingBox()).width>180);
      assert.ok(await referenceLabel.evaluate(label=>label.scrollWidth<=label.clientWidth));
      assert.ok((await barcode.boundingBox()).width<=420);
      if(width>640) {
        const barcodeCard=await pass.locator('.billing-pass').boundingBox();
        const orderDetails=await pass.locator('.shopping-pass-details').boundingBox();
        assert.ok(orderDetails.x>=barcodeCard.x+barcodeCard.width-1,'Order details should sit to the right of the barcode');
        const layout=await pass.locator('.shopping-pass').boundingBox();
        const footer=await pass.locator('.pass-footer').boundingBox();
        assert.ok(footer.y>=layout.y+layout.height-1,'Pass actions should remain below the pass and order details');
      }
      await visible(call);
      await visible(share);
      assert.ok(await confirmation.evaluate(section=>section.scrollWidth<=section.clientWidth));
      assert.ok(await pass.locator('.pass-footer').evaluate(footer=>footer.scrollWidth<=footer.clientWidth));
      const total=item.getByText('₹150',{exact:true});
      const product=item.getByText('Aged Basmati Rice',{exact:true});
      assert.ok((await total.boundingBox()).x>(await product.boundingBox()).x);
      assert.ok((await call.boundingBox()).height>=44);
      assert.ok((await share.boundingBox()).height>=44);
      assert.equal(await call.locator('svg').count(),1);
      assert.equal(await share.locator('svg').count(),2);
    }
    await page.setViewportSize({width:320,height:640});
    await page.waitForFunction(()=>!document.querySelector('.toast-rich'));
    await page.setViewportSize({width:1024,height:768});
    await StoreSettings.updateOne({key:'store'},{$set:{phone:'+91 (98765) 43212','branding.whatsapp':'+91 90000 11111'}});
    await page.evaluate(()=>sessionStorage.removeItem('sgs-shopping-session-v1'));
    await page.reload();
    const reference=await createPass();
    assert.equal(await pass.getByRole('link',{name:'Call to confirm order'}).getAttribute('href'),'tel:+919876543212');
    await visible(share);
    const opened=page.waitForEvent('popup');
    await share.click();
    const chat=await opened;
    await chat.waitForLoadState();
    const destination=new URL(chat.url());
    assert.equal(destination.origin,'https://wa.me');
    assert.equal(destination.pathname,'/919000011111');
    const text=destination.searchParams.get('text');
    assert.ok(text.includes('Billing pass reference: '+reference));
    assert.ok(text.includes('Customer: '+shopper));
    assert.match(text,/Aged Basmati Rice — Qty 1 packet · ₹150 each · Total ₹150/);
    assert.match(text,/Estimated total: ₹150/);
    await chat.close();
    await pass.getByRole('button',{name:'Add more items'}).click();
    await addRice();
    await page.getByRole('button',{name:'Add to active pass · '+reference}).click();
    await visible(share);
    const updatedText=new URL(await share.getAttribute('href')).searchParams.get('text');
    assert.match(updatedText,/Aged Basmati Rice — Qty 2 packet · ₹150 each · Total ₹300/);
    assert.match(updatedText,/Estimated total: ₹300/);
  } finally {
    await context.close();
    await ShoppingRequest.deleteMany({'contact.name':shopper});
    await Product.updateOne({sku:'BROWSER-SPIN'},{$unset:{mrp:1}});
    await StoreSettings.updateOne({key:'store'},{$unset:{phone:1,branding:1}});
  }
});

test('startup is visible without JavaScript and the storefront can retry an unavailable backend',async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const scripts = request => request.resourceType() === 'script';
    const blockScript = route => scripts(route.request()) ? route.abort() : route.continue();
    await page.route('**/*', blockScript);
    await page.goto(url);
    await visible(page.getByRole('status').filter({ hasText:'Loading the store' }));
    await page.unroute('**/*', blockScript);
    await page.addInitScript(()=>{
      globalThis.localStorage.setItem('smartmart-public-branding',JSON.stringify({
        storeName:'SmartMart 360',tagline:'',brandColor:'#7254a3',theme:'dark',
      }));
      globalThis.addEventListener('smartmart-startup-retry',()=>{globalThis.fixtureStartupRetry=true;});
    });
    await page.route('**/api/v1/**', async route => {
      if (await page.evaluate(()=>globalThis.fixtureStartupRetry===true)) {
        if (!route.request().url().endsWith('/settings')) return route.continue();
        const response = await route.fetch();
        const settings = await response.json();
        return route.fulfill({response,json:{...settings,name:'SmartMart 360',branding:{...settings.branding,storeName:'SmartMart 360'}}});
      }
      return route.fulfill({status:503,json:{message:'The store backend is temporarily unavailable.'}});
    });
    await page.reload();
    const splash = page.getByRole('region',{name:'Store startup'});
    await visible(splash.getByRole('heading',{name:'Surya General Store'}));
    await visible(splash.getByText('Discover more. Shop smarter.'));
    const retry = splash.getByRole('button',{name:'Try again',exact:true});
    await visible(retry);
    assert.equal(await splash.getByRole('progressbar').isVisible(),true);
    assert.equal(await splash.getByRole('link',{name:'Reload page',exact:true}).isVisible(),false);
    assert.equal(await splash.evaluate(node=>getComputedStyle(node).getPropertyValue('--start-card').trim()),'#342c40');
    await retry.click();
    await visible(page.getByRole('button',{ name:'Aged Basmati Rice' }).first());
    await splash.waitFor({state:'detached'});
    assert.equal(await page.title(),'Surya General Store');
  } finally {
    await context.close();
  }
});

test('mobile app navigation, swipe gallery, checkout controls and toast placement follow the store settings',{timeout:120000},async () => {
  const original=await StoreSettings.findOne({key:'store'}).lean();
  const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true,reducedMotion:'reduce'});
  const page=await context.newPage();
  const errors=[];
  const models=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{if(request.url().endsWith('.glb'))models.push(request.url());});
  try {
    await StoreSettings.updateOne({key:'store'},{$set:{customerExperience:{...experienceDefaults,mode:'shopping',shoppingBag:true,guestBrowsing:true,guestShopping:true,loginReminder:false}}});
    await page.goto(url);
    await visible(appNav(page));
    for(const [width,height] of [[320,640],[360,740],[375,812],[390,844],[412,915],[430,932],[480,854],[600,960],[768,1024],[820,1080],[1024,768],[844,390],[1280,900]]) {
      await page.setViewportSize({width,height});
      assert.ok(await noOverflow(page),'store overflow at '+width+'×'+height);
    }
    await page.setViewportSize({width:390,height:844});
    await appNav(page).getByRole('button',{name:'Categories',exact:true}).click();
    await visible(page.getByRole('heading',{name:'Categories',exact:true}));
    assert.match(page.url(),/view=categories/);
    await page.goBack();
    await visible(page.getByRole('heading',{name:/Everyday finds/}));
    await appNav(page).getByRole('button',{name:'Search',exact:true}).click();
    const search=page.getByRole('textbox',{name:'Search products'});
    await search.fill('Aged Basmati');
    await search.press('Enter');
    await visible(page.locator('#products .showroom-card').filter({hasText:'Aged Basmati Rice'}));
    await page.getByRole('button',{name:'Clear search'}).click();
    await visible(page.getByRole('region',{name:'Recent searches'}).getByRole('button',{name:'Aged Basmati'}));
    await page.getByRole('button',{name:'Clear history'}).click();
    await page.getByRole('button',{name:'Filters',exact:true}).click();
    const filters=page.getByRole('dialog',{name:'Filters and sorting'});
    await chooseOption(filters.getByLabel('Sort products'), 'Name');
    await filters.getByRole('button',{name:'Apply filters'}).click();
    await filters.waitFor({state:'hidden'});
    await appNav(page).getByRole('button',{name:'Home',exact:true}).click();
    const card=page.locator('#products .showroom-card').filter({hasText:'Aged Basmati Rice'});
    const image=card.getByRole('button',{name:'Aged Basmati Rice',exact:true});
    await image.scrollIntoViewIfNeeded();
    assert.equal(await card.getByRole('button',{name:'Next image'}).count(),0);
    assert.equal(await card.getByRole('button',{name:'3D View'}).count(),0);
    await visible(card.getByRole('button',{name:/Read product information/}));
    const box=await image.boundingBox();
    const touch=await context.newCDPSession(page);
    const y=box.y+box.height/2;
    const x=box.x+box.width*.8;
    await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    for(const offset of [15,35,60]) await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x-offset,y}]});
    await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await visible(card.getByText('2 / 2',{exact:true}));
    assert.equal(await page.getByRole('dialog',{name:'Aged Basmati Rice',exact:true}).count(),0);
    await image.tap();
    const gallery=page.getByRole('dialog',{name:'Aged Basmati Rice',exact:true});
    await visible(gallery);
    await visible(gallery.getByText('2 / 2',{exact:true}));
    await gallery.evaluate(dialog=>dialog.click());
    await visible(gallery);
    assert.equal(models.length,0,'3D downloaded before an explicit action');
    const modelDownload=page.waitForRequest(request=>request.url().endsWith('.glb'));
    await gallery.getByRole('button',{name:'3D View',exact:true}).click();
    await visible(page.getByRole('dialog',{name:/Product view/}));
    await modelDownload;
    await page.goBack();
    await visible(gallery);
    await page.goBack();
    await gallery.waitFor({state:'hidden'});
    const add=card.getByRole('button',{name:'Add to bag · Aged Basmati Rice',exact:true});
    await add.click();
    const toast=page.locator('.toast-stack').getByText('Added to shopping bag',{exact:true});
    await visible(toast);
    const toastBox=await toast.boundingBox();
    const toolbar=await page.locator('.kiosk-header').boundingBox();
    assert.ok(toastBox.y>=toolbar.y+toolbar.height,'toast overlaps the application toolbar');
    await appNav(page).getByRole('button',{name:'Shopping bag 1',exact:true}).click();
    await visible(page.getByRole('dialog',{name:'Your shopping bag'}).getByText('Aged Basmati Rice',{exact:true}));
    await page.keyboard.press('Escape');
    await StoreSettings.updateOne({key:'store'},{$set:{'customerExperience.shoppingBag':false}});
    await page.reload();
    await visible(appNav(page));
    assert.equal(await appNav(page).getByRole('button',{name:/Shopping bag/}).count(),0);
    assert.equal(await add.count(),0);
    assert.deepEqual(errors,[]);
  } finally {
    await StoreSettings.updateOne({key:'store'},{$set:{customerExperience:original.customerExperience}});
    await context.close();
  }
});
test('startup applies the saved light and dark theme and cached branding before the API responds',{timeout:45000},async () => {
  for(const theme of ['light','dark']) {
    const context=await browser.newContext({viewport:theme==='dark'?{width:390,height:844}:{width:1366,height:900},colorScheme:theme==='dark'?'light':'dark',reducedMotion:'reduce'});
    await context.addInitScript(value => {
      localStorage.setItem('smartmart-theme',value);
      localStorage.setItem('smartmart-public-branding',JSON.stringify({storeName:'Surya Mart',storeLogo:'/media/grocery.svg',favicon:'/media/grocery.svg',tagline:'Fresh finds for every day',brandColor:'#7254a3'}));
    },theme);
    let release;
    const hold=new Promise(resolve=>{release=resolve;});
    try {
      const page=await context.newPage();
      await page.route('**/api/v1/settings',async route=>{await hold;await route.continue();},{times:1});
      await page.goto(url);
      const splash=page.locator('#startup-splash');
      await visible(splash.getByRole('heading',{name:'Surya Mart'}));
      await visible(splash.getByText('Fresh finds for every day'));
      assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
      assert.deepEqual(await splash.evaluate(node=>({surface:getComputedStyle(node).getPropertyValue('--start-surface').trim(),scheme:getComputedStyle(node).colorScheme,motion:getComputedStyle(node.querySelector('.startup-orbits i')).animationName})),
        {surface:theme==='light'?'#fff8e7':'#211d2c',scheme:theme,motion:'none'});
      assert.equal(await page.locator('link[rel="icon"]').getAttribute('href'),'/media/grocery.svg');
      assert.ok(await noOverflow(page));
      await capture(page,'startup-'+theme);
      release();
      await splash.waitFor({state:'detached'});
      await page.goto(url+'/admin/login');
      await page.reload();
      await visible(page.getByRole('heading',{name:'Staff sign in'}));
    } finally { release();await context.close(); }
  }
});
test('Store Settings previews the fullscreen splash and branding pushes to another browser context',{timeout:60000},async () => {
  const admin=await browser.newPage({reducedMotion:'reduce'});
  const customerPage=await browser.newPage({reducedMotion:'reduce'});
  const original=await StoreSettings.findOne({key:'store'}).lean();
  try {
    await customerPage.goto(url);
    await customerPage.locator('#startup-splash').waitFor({state:'detached'});
    await admin.goto(url+'/admin/settings');
    await admin.getByLabel('Email',{exact:true}).fill(staff.email);
    await admin.getByLabel('Password',{exact:true}).fill(staff.password);
    await admin.getByRole('button',{name:'Sign in',exact:true}).click();
    await admin.getByRole('button',{name:'Generate QR codes',exact:true}).click();
    for(const [label,path] of [['Customer website','/'],['Admin portal','/admin/']]){
      const panel=admin.getByRole('region',{name:label,exact:true});
      const box=panel.getByRole('img',{name:label+' QR code'});
      await visible(box);
      const encoded=(await box.getAttribute('src')).split(',')[1];
      const {data,info}=await sharp(Buffer.from(encoded,'base64')).ensureAlpha().raw().toBuffer({resolveWithObject:true});
      const expected='https://surya-store.pages.dev'+path;
      assert.equal(jsQR(new Uint8ClampedArray(data),info.width,info.height)?.data,expected);
      assert.equal(await panel.getByRole('link',{name:expected,exact:true}).getAttribute('href'),expected);
      const [download]=await Promise.all([admin.waitForEvent('download'),panel.getByRole('link',{name:/Download/}).click()]);
      assert.equal(download.suggestedFilename(),label.startsWith('Admin')?'surya-admin-qr.png':'surya-customer-qr.png');
    }
    await capture(admin,'website-qr-codes');
    await admin.getByLabel('Shop name',{exact:true}).fill('Surya Mart Preview');
    await admin.getByRole('button',{name:'Preview Loading Screen'}).click();
    const preview=admin.getByRole('dialog',{name:'Loading screen preview'});
    await visible(preview.getByRole('heading',{name:'Surya Mart Preview'}));
    const bounds=await preview.boundingBox();
    const viewport=admin.viewportSize();
    assert.equal(bounds.width,viewport.width);
    assert.equal(bounds.height,viewport.height);
    await preview.getByRole('button',{name:'Dark',exact:true}).click();
    assert.equal(await preview.locator('.startup-splash').getAttribute('data-preview-theme'),'dark');
    await preview.getByRole('button',{name:'Light',exact:true}).click();
    assert.equal(await preview.locator('.startup-splash').getAttribute('data-preview-theme'),'light');
    await admin.keyboard.press('Escape');
    await preview.waitFor({state:'detached'});
    await admin.getByRole('button',{name:'Save settings'}).click();
    await visible(admin.getByText('Store settings saved',{exact:true}));
    await customerPage.waitForFunction(() => document.title === 'Surya Mart Preview');
    const brandingCache=await customerPage.evaluate(()=>JSON.parse(globalThis.localStorage.getItem('smartmart-public-branding')));
    assert.equal(brandingCache.storeName,'Surya Mart Preview');
  } finally {
    await StoreSettings.updateOne({key:'store'},{$set:{name:original.name}});
    await Promise.all([admin.close(),customerPage.close()]);
  }
});
test('tablet kiosk supports theme persistence, Hindi, customer session and a request handed to POS',{timeout:90000},async () => {
  const context = await browser.newContext({viewport:{width:800,height:1024},hasTouch:true,colorScheme:'light',reducedMotion:'reduce'});
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  await page.clock.install();
  const errors = [];
  page.on('pageerror',error => errors.push(error.message));
  await page.goto(url);
  await visible(page.getByRole('heading',{name:/Everyday finds/}));
  await visible(page.getByRole('button',{name:'Aged Basmati Rice'}).first());
  assert.ok(await noOverflow(page));
  const heroColor = await page.getByRole('heading',{name:/Everyday finds/}).evaluate(node => getComputedStyle(node).fontFamily);
  assert.match(heroColor,/Georgia/);
  await openAccount(page);
  await page.getByRole('button',{name:'Change theme'}).click();
  await page.locator('html.dark').waitFor({state:'attached'});
  await page.reload();
  await page.locator('html.dark').waitFor({state:'attached'});
  assert.equal(await page.locator('html').getAttribute('data-preference'),'dark');
  await openAccount(page);
  await page.getByRole('button',{name:'Switch to Hindi'}).click();
  await visible(page.getByRole('heading',{name:'श्रेणी से देखें'}));
  await openAccount(page);
  await page.getByRole('button',{name:'Switch to English'}).click();
  await appSignIn(page);
  await visible(page.getByRole('heading',{name:'Customer sign in'}));
  await capture(page,'customer-login');
  await signInWithMobile(page);
  await visible(page.getByRole('alert').getByText(/Customer not found/));
  await page.getByRole('link',{name:'Create a customer account',exact:true}).click();
  await visible(page.getByRole('heading',{name:'Create an account'}));
  await capture(page,'customer-registration');
  await signInWithMobile(page,{register:true});
  await mobileAccount(page,true);
  if (process.env.BROWSER_SCREENSHOT_DIR && existsSync(process.env.BROWSER_SCREENSHOT_DIR)) {
    await page.screenshot({path:process.env.BROWSER_SCREENSHOT_DIR + '/kiosk-tablet.png',fullPage:true});
  }
  await page.getByRole('button',{name:/^Product details.*Aged Basmati Rice$/}).click();
  await visible(page.getByRole('dialog',{name:'Aged Basmati Rice'}));
  await capture(page,'product-detail');
  await page.getByRole('button',{name:'Toggle image zoom'}).press('ArrowRight');
  await page.getByRole('button',{name:'Toggle image zoom'}).click();
  await page.getByRole('button',{name:'Favourite',exact:true}).click();
  await page.getByRole('button',{name:'Add to bag',exact:true}).click();
  await visible(page.getByRole('button',{name:'Shopping bag 1',exact:true}));
  await page.reload();
  await page.getByRole('button',{name:'Shopping bag 1',exact:true}).click();
  await page.getByRole('button',{name:'Create Billing Pass'}).click();
  await visible(page.getByRole('img',{name:/CODE 128 barcode/}));
  assert.equal(await page.getByRole('dialog',{name:'Customer details'}).count(),0);
  const code = await page.locator('.billing-pass-reference strong').textContent();
  await page.reload();
  await page.getByRole('button',{name:'Shopping bag 0',exact:true}).click();
  await visible(page.getByRole('img',{name:/CODE 128 barcode/}));
  assert.equal(await page.locator('.billing-pass-reference strong').textContent(),code);
  const barcodePng=await page.getByRole('img',{name:/CODE 128 barcode/}).screenshot();
  const legacyQr=await QRCode.toDataURL(code,{margin:4,width:384,errorCorrectionLevel:'M'});
  await capture(page,'shopping-bag-billing-pass');
  const requestStock = await Product.findOne({sku:'BROWSER-RICE'});
  assert.equal(requestStock.quantity,3000);
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await openAccount(page);
  await page.getByRole('dialog',{name:'Account',exact:true}).getByRole('button',{name:customer.name,exact:true}).click();
  await page.getByRole('button',{name:'Log out'}).click();
  await mobileAccount(page,false);
  assert.equal(await page.getByRole('button',{name:'Shopping bag 0'}).count(),1);
  await page.setViewportSize({width:360,height:740});
  await openAccount(page);
  await page.getByRole('button',{name:'Change theme'}).click();
  assert.equal(await page.locator('html').getAttribute('data-theme'),'light');
  assert.ok(await noOverflow(page));
  await page.setViewportSize({width:800,height:1024});
  await appSignIn(page);
  await signInWithMobile(page);
  await mobileAccount(page,true);
  await page.clock.runFor(62000);
  await mobileAccount(page,false);
  assert.equal(await page.getByRole('button',{name:'Shopping bag 0'}).count(),1);
  await context.close();
  assert.deepEqual(errors,[]);

  const admin = await browser.newPage({viewport:{width:1366,height:900},colorScheme:'light',reducedMotion:'reduce'});
  admin.setDefaultTimeout(12000);
  const adminErrors = [];
  admin.on('pageerror',error => adminErrors.push(error.message));
  await admin.goto(url + '/admin');
  await visible(admin.getByRole('heading',{name:'Staff sign in'}));
  await capture(admin,'owner-login');
  await admin.getByLabel('Email').fill(staff.email);
  await admin.getByLabel('Password',{exact:true}).fill(staff.password);
  await admin.getByRole('button',{name:'Sign in',exact:true}).click();
  try {await visible(admin.getByRole('heading',{name:'Store overview'}));}
  catch (error) {
    if (process.env.BROWSER_SCREENSHOT_DIR) await admin.screenshot({path:process.env.BROWSER_SCREENSHOT_DIR + '/admin-failure.png'});
    throw new Error(error.message + '\nURL ' + admin.url() + '\nPage errors ' + adminErrors.join(', ') + '\nPage text ' + await admin.locator('body').innerText());
  }
  await visible(admin.getByText('Gross revenue',{exact:true}));
  await capture(admin,'admin-dashboard');
  await staffLink(admin,'Customer Experience','Settings');
  await visible(admin.getByRole('heading',{name:'Customer Experience'}));
  const sidebar=admin.getByRole('navigation',{name:'Staff navigation'});
  assert.deepEqual(await sidebar.getByRole('link').allTextContents().then(items=>items.slice(0,2)),['Dashboard','Products']);
  for(const name of ['Customer Shopping Controls','Login & Popup Settings','Notifications & Sound','Store Branding & Footer','WhatsApp Billing','Accessibility & Voice']){
    assert.equal(await admin.getByRole('button',{name,exact:true}).getAttribute('aria-expanded'),'false');
    assert.equal(await sidebar.getByRole('link',{name,exact:true}).count(),0);
  }
  await capture(admin,'customer-experience');
  const shopping=admin.getByRole('button',{name:'Customer Shopping Controls',exact:true});
  const billing=admin.getByRole('button',{name:'WhatsApp Billing',exact:true});
  await shopping.press('Enter');await billing.click();
  assert.equal(await shopping.getAttribute('aria-expanded'),'true');
  assert.equal(await admin.getByLabel('WhatsApp Billing Mode').textContent(),'Free WhatsApp Sharing');
  await admin.getByRole('button',{name:'Toggle dark mode'}).click();
  await shopping.click();
  await admin.evaluate(()=>globalThis.scrollTo(0,0));
  await capture(admin,'experience-expanded-dark');
  await admin.setViewportSize({width:390,height:844});
  await admin.waitForFunction(()=>document.querySelector('.sidebar').getBoundingClientRect().right<=1);
  await admin.evaluate(()=>globalThis.scrollTo(0,0));
  assert.ok(await noOverflow(admin));
  await capture(admin,'experience-mobile');
  await admin.setViewportSize({width:1440,height:900});
  await admin.getByRole('button',{name:'Toggle dark mode'}).click();
  await staffLink(admin,'3D generation','Product tools');
  await visible(admin.getByRole('heading',{name:'Job history'}));
  await capture(admin,'generation-workflow');
  await admin.getByRole('button',{name:'Collapse sidebar'}).click();
  await visible(admin.getByRole('button',{name:'Expand sidebar'}));
  await admin.getByRole('button',{name:'Expand sidebar'}).click();
  if (process.env.BROWSER_SCREENSHOT_DIR) {
    await admin.screenshot({path:process.env.BROWSER_SCREENSHOT_DIR + '/premium-admin-light.png'});
    await admin.getByRole('button',{name:'Toggle dark mode'}).click();
    await admin.locator('html.dark').waitFor({state:'attached'});
    await admin.screenshot({path:process.env.BROWSER_SCREENSHOT_DIR + '/premium-admin-dark.png'});
    await admin.getByRole('button',{name:'Toggle dark mode'}).click();
  }
  await admin.getByRole('link',{name:'Point of sale',exact:true}).click();
  await admin.getByRole('button',{name:'Enter Reference Number'}).click();
  await visible(admin.getByRole('textbox',{name:'Name, mobile or billing reference'}));
  const manual=admin.getByRole('textbox',{name:'Name, mobile or billing reference'});
  await manual.fill(code);
  await manual.press('Enter');
  await visible(admin.getByText('In Billing · '+code,{exact:true}));
  await capture(admin,'manual-reference-lookup');
  await admin.getByRole('button',{name:'Clear bill'}).click();
  await admin.getByRole('button',{name:'Scan Customer Billing Pass Barcode'}).click();
  await capture(admin,'pos-billing-pass-scanner');
  await admin.getByLabel('Scan from image').setInputFiles({name:'billing-pass.png',mimeType:'image/png',buffer:barcodePng});
  await visible(admin.getByText('In Billing · '+code,{exact:true}));

  await admin.getByRole('button',{name:'Clear bill'}).click();
  await admin.getByRole('button',{name:'Scan Customer Billing Pass Barcode'}).click();
  await admin.getByLabel('Scan from image').setInputFiles({name:'legacy-shopping-qr.png',mimeType:'image/png',buffer:Buffer.from(legacyQr.split(',')[1],'base64')});
  await visible(admin.getByText('In Billing · '+code,{exact:true}));

  await admin.getByRole('button',{name:'Clear bill'}).click();
  const validBarcode={}, differentBarcode={};
  JsBarcode(validBarcode,code,{format:'CODE128B'});
  JsBarcode(differentBarcode,(code[0]==='A'?'B':'A')+code.slice(1),{format:'CODE128B'});
  const validBars=validBarcode.encodings[0].data;
  // Change one symbol while preserving the checksum to simulate a bad camera read.
  const badBars=validBars.slice(0,11)+differentBarcode.encodings[0].data.slice(11,22)+validBars.slice(22);
  await admin.evaluate(({validBars,badBars})=>{
    const g=globalThis;
    Object.defineProperty(g,'BarcodeDetector',{configurable:true,value:undefined});
    Object.defineProperty(g.navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>{
      const canvas=g.document.createElement('canvas');
      canvas.width=720;canvas.height=540;
      const ctx=canvas.getContext('2d');
      let bars=badBars;
      const draw=()=>{
        ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
        ctx.fillStyle='#000';
        const left=(canvas.width-bars.length*3)/2;
        for(let index=0;index<bars.length;index++)if(bars[index]==='1')ctx.fillRect(left+index*3,185,3,170);
      };
      draw();
      const stream=canvas.captureStream(20),track=stream.getVideoTracks()[0],stop=track.stop.bind(track);
      const timer=setInterval(draw,50);
      g.showValidBarcode=()=>{bars=validBars;draw();};
      track.stop=()=>{clearInterval(timer);stop();g.document.body.dataset.mockCameraStopped='true';};
      return stream;
    }});
  },{validBars,badBars});
  await admin.getByRole('button',{name:'Scan Customer Billing Pass Barcode'}).click();
  await admin.waitForFunction(()=>document.querySelector('.pos-scanner-preview video')?.currentTime>=.3);
  await visible(admin.getByText('Fit the whole barcode between the corners.',{exact:true}));
  await admin.evaluate(()=>globalThis.showValidBarcode());
  await visible(admin.getByText('In Billing · '+code,{exact:true}));
  assert.equal(await admin.locator('body').getAttribute('data-mock-camera-stopped'),'true');

  assert.equal((await Product.findOne({sku:'BROWSER-RICE'})).quantity,3000);
  await visible(admin.getByRole('button',{name:'Complete sale'}));
  await admin.getByRole('button',{name:'Complete sale'}).click();
  await visible(admin.getByRole('dialog',{name:'Payment successful'}));
  const invoiceTotal = admin.getByRole('dialog').locator('.grand-total');
  await visible(invoiceTotal);
  assert.match(await invoiceTotal.innerText(),/Invoice total\s+\u20b9150/u);
  assert.equal((await Product.findOne({sku:'BROWSER-RICE'})).quantity,2000);
  await admin.getByRole('button',{name:'Close',exact:true}).click();
  await staffLink(admin,'Sales & returns','Sales & reports');
  await visible(admin.getByText('Manual sharing',{exact:true}));
  await capture(admin,'invoice-history');
  await admin.getByRole('button',{name:'Return',exact:true}).click();
  await admin.getByLabel('Aged Basmati Rice · up to 1').fill('1');
  await admin.getByLabel('Reason').fill('Returned in unopened packaging');
  await admin.getByRole('button',{name:'Record return & refund'}).click();
  await visible(admin.getByText('Refund recorded',{exact:true}));
  assert.equal((await Product.findOne({sku:'BROWSER-RICE'})).quantity,3000);
  await admin.setViewportSize({width:800,height:1024});
  assert.ok(await noOverflow(admin));
  await admin.getByRole('button',{name:'Open sidebar'}).click();
  await admin.getByRole('link',{name:'Products',exact:true}).click();
  await visible(admin.getByRole('heading',{name:'Product catalogue'}));
  await admin.getByRole('button',{name:'Add product',exact:true}).click();
  const form = admin.getByRole('dialog',{name:'Add product'});
  const skuInput = form.getByLabel('SKU',{exact:true});
  await visible(form.getByText('SKU is automatically generated and cannot be edited.',{exact:true}));
  await visible(form.getByRole('button',{name:'Copy SKU',exact:true}));
  await admin.waitForFunction(el=>/^SGS-\d{3,}$/.test(el.value),await skuInput.elementHandle());
  const previewSku = await skuInput.inputValue();
  assert.equal(await skuInput.evaluate(el=>el.readOnly),true);
  await skuInput.click();
  await admin.keyboard.type('CUSTOM');
  assert.equal(await skuInput.inputValue(),previewSku);
  await form.getByRole('button',{name:'Copy SKU',exact:true}).click();
  await visible(form.getByRole('button',{name:'SKU copied',exact:true}));
  await form.getByLabel('Product name',{exact:true}).fill('Steel Spice Tin');
  await chooseOption(form.getByLabel('Category',{exact:true}), 'Grocery');
  await form.getByLabel('Selling price',{exact:true}).fill('129');
  const file=await sharp({create:{width:80,height:60,channels:3,background:'#98776e'}}).png().toBuffer();
  const [photo]=await Promise.all([admin.waitForEvent('filechooser'),form.getByRole('button',{name:'Upload image',exact:true}).first().click()]);
  await photo.setFiles({name:'fixture.png',mimeType:'image/png',buffer:file});
  await visible(form.getByRole('img',{name:'Image 1',exact:true}));
  const [captureInput]=await Promise.all([admin.waitForEvent('filechooser'),form.getByRole('button',{name:'Take photo',exact:true}).first().click()]);
  assert.equal(await captureInput.element().getAttribute('capture'),'environment');
  await captureInput.setFiles({name:'fixture-angle.png',mimeType:'image/png',buffer:file});
  await visible(form.getByRole('img',{name:'Image 2',exact:true}));
  const second=await form.getByRole('img',{name:'Image 2',exact:true}).getAttribute('src');
  await form.getByRole('button',{name:'Set as main',exact:true}).click();
  assert.equal(await form.getByRole('img',{name:'Image 1',exact:true}).getAttribute('src'),second);
  await form.getByRole('button',{name:'Save',exact:true}).click();
  await visible(admin.getByText('Product created · SKU '+previewSku,{exact:true}));
  const row = admin.locator('.admin-product-cards li').filter({hasText:'Steel Spice Tin'});
  await visible(row);
  const createdTin = await Product.findOne({name:'Steel Spice Tin'});
  assert.match(createdTin.sku,/^SGS-\d{3,}$/);
  assert.equal(createdTin.images[0],second);
  await row.getByRole('button',{name:'Edit',exact:true}).click();
  const edited = admin.getByRole('dialog',{name:'Edit product'});
  const editSkuInput = edited.getByLabel('SKU',{exact:true});
  assert.equal(await editSkuInput.inputValue(),createdTin.sku);
  assert.equal(await editSkuInput.evaluate(el=>el.readOnly),true);
  await editSkuInput.click();
  await admin.keyboard.type('HACK');
  assert.equal(await editSkuInput.inputValue(),createdTin.sku);
  await edited.getByLabel('Product name',{exact:true}).fill('Stackable Steel Spice Tin');
  await edited.getByRole('button',{name:'Save',exact:true}).click();
  assert.equal((await Product.findById(createdTin._id)).sku,createdTin.sku);
  await row.getByLabel('More actions',{exact:true}).click();
  await row.getByRole('checkbox',{name:'Select for bulk edit'}).check();
  await admin.getByRole('button',{name:'Apply status'}).click();
  await visible(row.getByText(new RegExp(createdTin.sku+'.*archived')));
  assert.equal((await Product.findById(createdTin._id)).status,'archived');
  if (process.env.BROWSER_SCREENSHOT_DIR && existsSync(process.env.BROWSER_SCREENSHOT_DIR)) {
    await admin.screenshot({path:process.env.BROWSER_SCREENSHOT_DIR + '/admin-tablet.png',fullPage:true});
  }
  await admin.getByRole('button',{name:'Open sidebar'}).click();
  await staffLink(admin,'Staff','Settings');
  await admin.getByRole('button',{name:'Add team member'}).click();
  const staffForm=admin.getByRole('dialog',{name:'Create a staff account'});
  await staffForm.getByLabel('Full name').fill('Test Till Operator');
  await staffForm.getByLabel('Email',{exact:true}).fill('till@browser.test');
  await staffForm.getByLabel('Password (at least 12 characters)',{exact:true}).fill(randomBytes(16).toString('hex'));
  await chooseOption(staffForm.getByLabel('Role',{exact:true}), 'Cashier');
  await staffForm.getByRole('button',{name:'Save',exact:true}).click();
  const staffRow=admin.getByRole('row',{name:/Test Till Operator/});
  await visible(staffRow);
  await staffRow.getByRole('button',{name:'Edit',exact:true}).click();
  const permissions=admin.getByRole('dialog',{name:'Edit staff account'});
  await permissions.getByRole('checkbox',{name:'Allow returns and refunds'}).check();
  await permissions.getByRole('button',{name:'Save',exact:true}).click();
  await visible(staffRow.getByText('POS and returns',{exact:true}));
  await staffRow.getByRole('button',{name:'Deactivate',exact:true}).click();
  await admin.getByRole('dialog',{name:'Deactivate staff account'}).getByRole('button',{name:'Deactivate',exact:true}).click();
  await visible(staffRow.getByText('inactive',{exact:true}));
  await admin.close();
  assert.deepEqual(adminErrors,[]);
});

test('premium kiosk supports drawers, gallery controls, product views, voice and named viewports',{timeout:90000},async () => {
  const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,colorScheme:'light',reducedMotion:'no-preference'});
  await context.addInitScript(()=>{
    const g=globalThis;
    Object.defineProperty(g,'SpeechRecognition',{configurable:true,value:undefined});
    Object.defineProperty(g,'webkitSpeechRecognition',{configurable:true,value:undefined});
    Object.defineProperty(g,'speechSynthesis',{configurable:true,value:{
      getVoices:()=>[{lang:'en-IN'}],addEventListener(){},removeEventListener(){},cancel(){},
      speak(value){g.document.body.dataset.spoken=value.text;value.onstart();},pause(){},resume(){},
    }});
    Object.defineProperty(g,'SpeechSynthesisUtterance',{configurable:true,value:class{constructor(text){this.text=text;}}});
  });
  const page=await context.newPage();
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(url);
  await visible(page.getByRole('heading',{name:/Everyday finds/}));
  for(const [width,height] of [[390,844],[768,1024],[1024,768],[1440,900]]) {
    await page.setViewportSize({width,height});
    assert.ok(await noOverflow(page),'layout overflow at '+width);
  }
  if(process.env.BROWSER_SCREENSHOT_DIR)await page.screenshot({path:process.env.BROWSER_SCREENSHOT_DIR+'/premium-kiosk-light.png'});
  const header=page.locator('.kiosk-header');
  await visible(header.getByText('Surya General Store',{exact:true}));
  assert.equal(await header.locator('.golden-sun img').evaluate(img=>img.complete&&img.naturalWidth>0),true);
  assert.equal(await page.getByRole('dialog',{name:'Customer sign in'}).count(),0);
  await page.emulateMedia({reducedMotion:'reduce'});
  await header.getByRole('link',{name:'Sign in',exact:true}).click();
  const login=page.locator('.auth-layout');
  await visible(login.getByLabel('Mobile number',{exact:true}));
  await visible(login.locator('.auth-visual').getByRole('heading',{name:'Your next store visit starts here.'}));
  assert.equal(await login.locator('.golden-brand-name').evaluate(node=>getComputedStyle(node).color),'rgb(245, 239, 231)');
  assert.equal(new URL(page.url()).pathname,'/login');
  await capture(page,'desktop-login-light');
  await login.getByRole('link',{name:'Browse as a guest'}).click();
  await login.waitFor({state:'hidden'});
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.getByRole('button',{name:'Voice search',exact:true}).click();
  await visible(page.getByText('Voice search is unavailable here. Type in the search field instead.',{exact:true}));
  const search=page.getByRole('textbox',{name:'Search products'});
  await search.fill('Basmati');
  await search.press('Enter');
  const product=page.locator('.product-card').filter({hasText:'Aged Basmati Rice'}).first();
  await visible(product);
  await product.getByRole('button',{name:'Add to bag · Aged Basmati Rice',exact:true}).click();
  await page.getByRole('button',{name:'Shopping bag 1'}).click();
  const quickBag=page.getByRole('dialog',{name:'Your shopping bag'});
  await quickBag.getByRole('button',{name:'Decrease quantity'}).click();
  await quickBag.getByRole('button',{name:'Close',exact:true}).click();
  assert.equal(await product.getByRole('button',{name:'Previous image'}).count(),0);
  assert.equal(await product.getByRole('button',{name:'Next image'}).count(),0);
  assert.equal(await product.getByRole('button',{name:'Pause slideshow'}).count(),0);
  assert.equal(await product.locator('.carousel-dots').count(),0);
  await product.locator('.carousel-media button').first().press('ArrowRight');
  assert.equal(await product.locator('.carousel-media').getAttribute('data-slide-index'),'1');
  const gallery=await openGallery(product,page,'Aged Basmati Rice');
  await gallery.getByRole('button',{name:'3D View'}).click();
  const viewer=page.getByRole('dialog',{name:/Product view/});
  await visible(viewer.getByText('Real 3D model',{exact:true}));
  await visible(viewer.getByText('Illustrative model',{exact:true}));
  await viewer.locator('canvas').waitFor({state:'visible'});
  await viewer.getByText('Loading 3D model…',{exact:true}).waitFor({state:'hidden'});
  await capture(page,'3d-product-viewer');
  assert.equal(await viewer.locator('canvas').count(),1);
  await viewer.getByRole('button',{name:'Zoom in'}).click();
  await viewer.getByRole('button',{name:'Reset view'}).click();
  await viewer.getByRole('button',{name:'Close',exact:true}).click();
  await gallery.getByRole('button',{name:'Close',exact:true}).click();
  await product.getByRole('button',{name:/Read product information/}).click();
  const assistant=page.getByRole('dialog',{name:'Voice assistant'});
  await visible(assistant.getByText(/Selling price/));
  assert.equal(await page.locator('body').getAttribute('data-spoken'),null);
  await assistant.getByRole('button',{name:'Play',exact:true}).click();
  await visible(assistant.getByText('Speaking',{exact:true}));
  assert.match(await page.locator('body').getAttribute('data-spoken'),/Aged Basmati Rice/);
  await assistant.getByRole('button',{name:'Pause',exact:true}).click();
  await assistant.getByRole('button',{name:'Resume',exact:true}).click();
  await assistant.getByRole('button',{name:'Stop',exact:true}).click();
  await chooseOption(assistant.getByLabel('Voice language'), 'हिन्दी');
  const hindiAssistant=page.getByRole('dialog',{name:'आवाज़ सहायक'});
  await visible(hindiAssistant.getByText(/बिक्री मूल्य/));
  await visible(hindiAssistant.getByRole('button',{name:'चलाएं',exact:true}));
  await hindiAssistant.getByRole('button',{name:'Close',exact:true}).click();
  await product.getByRole('button',{name:/^View details.*Aged Basmati Rice$/}).click();
  const detail=page.getByRole('dialog',{name:'Aged Basmati Rice',exact:true});
  await detail.getByRole('button',{name:'Add to shopping list'}).click();
  await detail.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:'Shopping list',exact:true}).click();
  const list=page.getByRole('dialog',{name:'Shopping list',exact:true});
  const quantity=list.getByRole('spinbutton',{name:'Quantity for Aged Basmati Rice'});
  await quantity.fill('2');
  assert.equal(await quantity.inputValue(),'2');
  await list.getByRole('button',{name:'Add available items to bag'}).click();
  await list.getByRole('button',{name:'Remove Aged Basmati Rice'}).click();
  await visible(list.getByText('No products here yet'));
  await list.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:'Recently viewed',exact:true}).click();
  const history=page.getByRole('dialog',{name:'Recently viewed',exact:true});
  await visible(history.getByRole('button',{name:'Aged Basmati Rice',exact:true}));
  await history.getByRole('button',{name:'Clear browsing history'}).click();
  await visible(history.getByText('No products here yet'));
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'Filters',exact:true}).click();
  await page.getByLabel('Maximum',{exact:true}).fill('90');
  await page.getByRole('button',{name:'Apply filters'}).click();
  await visible(page.getByText('No products found',{exact:true}));
  await page.getByRole('button',{name:'Clear filters',exact:true}).click();
  await visible(product);
  await page.getByRole('button',{name:'Change theme'}).click();
  await page.locator('html.dark').waitFor({state:'attached'});
  if(process.env.BROWSER_SCREENSHOT_DIR){await page.evaluate(()=>globalThis.scrollTo(0,0));await page.screenshot({path:process.env.BROWSER_SCREENSHOT_DIR+'/premium-kiosk-dark.png'});}
  await page.getByRole('button',{name:'Fullscreen',exact:true}).click();
  await page.waitForFunction(()=>document.fullscreenElement===document.documentElement);
  await page.evaluate(()=>document.exitFullscreen());
  await page.goto(url+'/admin/login');
  await visible(page.getByRole('heading',{name:'Staff sign in'}));
  if(process.env.BROWSER_SCREENSHOT_DIR)await page.screenshot({path:process.env.BROWSER_SCREENSHOT_DIR+'/premium-staff-login.png'});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto(url+'/login');
  await visible(page.getByRole('heading',{name:'Customer sign in'}));
  await page.locator('#startup-splash').waitFor({state:'detached'});
  assert.equal(new URL(page.url()).pathname,'/login');
  await capture(page,'desktop-login-dark');
  await page.getByRole('link',{name:'Create a customer account',exact:true}).click();
  await visible(page.getByRole('heading',{name:'Create an account'}));
  assert.deepEqual(errors,[]);
  await context.close();
});

test('ordered photo rotation and unavailable-WebGL fallback keep the kiosk usable',{timeout:60000},async () => {
  const context=await browser.newContext({viewport:{width:1280,height:900},hasTouch:true,reducedMotion:'reduce'});
  await context.addInitScript(()=>{
    const g=globalThis;
    const original=g.HTMLCanvasElement.prototype.getContext;
    g.HTMLCanvasElement.prototype.getContext=function(type,...args){
      return ['webgl','webgl2','experimental-webgl'].includes(type)?null:original.call(this,type,...args);
    };
    Object.defineProperty(g,'SpeechRecognition',{configurable:true,value:class{
      start(){
        this.onstart?.();
        g.queueMicrotask(()=>{
          this.onresult?.({results:[[{transcript:'Chawal kitne ka hai'}]]});
          this.onend?.();
        });
      }
      stop(){this.onend?.();}
      abort(){this.onend?.();}
    }});
  });
  const page=await context.newPage();
  page.setDefaultTimeout(12000);
  await page.goto(url);
  await visible(page.getByRole('heading',{name:/Everyday finds/}));
  await page.getByRole('button',{name:'Voice search',exact:true}).tap();
  const search=page.getByRole('textbox',{name:'Search products'});
  assert.equal(await search.inputValue(),'rice');
  const rice=page.locator('.product-card').filter({hasText:'Aged Basmati Rice'});
  const gallery=await openGallery(rice,page,'Aged Basmati Rice');
  await gallery.getByRole('button',{name:'3D View',exact:true}).tap();
  const viewer=page.getByRole('dialog',{name:/Product view/});
  await visible(viewer.getByText('Single-image perspective preview',{exact:true}));
  await visible(viewer.getByText(/3D rendering is unavailable/));
  await viewer.getByRole('button',{name:'Zoom in'}).tap();
  assert.match(await viewer.getByRole('img',{name:'Aged Basmati Rice'}).getAttribute('style'),/scale\(1\.2\)/);
  await viewer.getByRole('button',{name:'Close',exact:true}).tap();
  await gallery.getByRole('button',{name:'Close',exact:true}).tap();
  await search.fill('Ordered Bottle');
  await search.press('Enter');
  const spin=await openGallery(page.locator('.product-card').filter({hasText:'Ordered Bottle Photos'}),page,'Ordered Bottle Photos');
  await spin.getByRole('button',{name:'360° Photos',exact:true}).tap();
  await visible(viewer.getByText('360° photo sequence',{exact:true}));
  await viewer.getByRole('button',{name:'Next angle'}).tap();
  assert.equal(await viewer.getByRole('img',{name:'Ordered Bottle Photos'}).getAttribute('src'),'/media/plastic-2.svg');
  await viewer.getByRole('region',{name:'Drag to rotate product photos'}).press('ArrowLeft');
  assert.equal(await viewer.getByRole('img',{name:'Ordered Bottle Photos'}).getAttribute('src'),'/media/plastic-1.svg');
  await context.close();
});


test('Owner mode changes reach open kiosks and preserve an existing bag',{timeout:60000},async () => {
  const context=await browser.newContext({viewport:{width:1280,height:900},reducedMotion:'reduce'});
  const owner=await context.newPage(), kiosk=await context.newPage();
  try {
    await owner.goto(url+'/admin/settings/customer-experience');
    await owner.getByLabel('Email').fill(staff.email);
    await owner.getByLabel('Password',{exact:true}).fill(staff.password);
    await owner.getByRole('button',{name:'Sign in',exact:true}).click();
    const save=async()=>{
      await owner.getByRole('button',{name:'Save shopping controls',exact:true}).click();
      await owner.getByText('Shopping controls saved',{exact:true}).last().waitFor({state:'visible'});
    };
    await visible(owner.getByRole('heading',{name:'Customer Experience'}));
    await owner.getByRole('button',{name:'Customer Shopping Controls',exact:true}).click();
    assert.equal(await owner.getByRole('slider',{name:/Image slideshow interval/}).inputValue(),'2500');
    await kiosk.goto(url);
    await kiosk.getByRole('navigation',{name:'Store controls'}).getByRole('link',{name:'Sign in',exact:true}).click();
    await signInWithMobile(kiosk);
    await visible(kiosk.getByRole('button',{name:'Browser',exact:true}));
    const open=()=>kiosk.getByRole('button',{name:/View details.*Aged Basmati Rice/}).click();
    const detail=kiosk.getByRole('dialog',{name:'Aged Basmati Rice',exact:true});
    await open();
    await detail.getByRole('button',{name:'Add to bag'}).click();
    const bag=kiosk.getByRole('button',{name:'Shopping bag 1',exact:true});
    await visible(bag);
    await owner.getByRole('radio',{name:'Catalogue Only Mode'}).check();
    await save();
    await bag.waitFor({state:'hidden'});
    await open();
    await visible(detail);
    assert.equal(await detail.getByRole('spinbutton').count(),0);
    assert.equal(await detail.getByRole('button',{name:'Add to bag'}).count(),0);
    assert.equal(await kiosk.getByRole('button',{name:'Shopping list',exact:true}).count(),0);
    await detail.getByRole('button',{name:'Close',exact:true}).click();
    await owner.reload();
    await owner.getByRole('button',{name:'Customer Shopping Controls',exact:true}).click();
    assert.equal(await owner.getByRole('radio',{name:'Catalogue Only Mode'}).isChecked(),true);
    await owner.getByRole('radio',{name:'Enable Customer Shopping'}).check();
    await owner.getByRole('switch',{name:'Enable Billing Pass Scanning'}).uncheck();
    await save();
    await bag.click();
    await kiosk.getByRole('button',{name:'Generate shopping request'}).click();
    await visible(kiosk.getByText(/^[A-F0-9]{10}$/));
    assert.equal(await kiosk.getByRole('img',{name:/CODE 128 barcode/}).count(),0);
    assert.equal((await Product.findOne({sku:'BROWSER-RICE'})).quantity,3000);
    await visible(owner.getByRole('heading',{name:'Customer Experience'}));
  } finally {await context.close();}
});

test('visible cards advance their photos independently and identify unavailable stock',{timeout:35000},async()=>{
  const page=await browser.newPage({viewport:{width:1440,height:1024},reducedMotion:'no-preference'});
  try {
    const category=await Category.findOne({slug:'grocery'});
    await Product.create({_id:'65a000000000000000000002',sku:'BROWSER-CAROUSEL',name:'Second Image Gallery',category:category.id,unit:'piece',price:18000,
      images:['/media/plastic-1.svg','/media/plastic-2.svg'],featured:true});
    await page.goto(url);
    const rice=page.locator('.product-card').filter({hasText:'Aged Basmati Rice'});
    const other=page.locator('.product-card').filter({hasText:'Second Image Gallery'});
    await visible(other.getByText('Out of stock',{exact:true}));
    await visible(rice.getByText('In stock',{exact:true}));
    await page.locator('.showroom-grid').scrollIntoViewIfNeeded();
    await page.evaluate(()=>globalThis.scrollTo(0,globalThis.scrollY+document.querySelector('.showroom-grid').getBoundingClientRect().top-130));
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('.showroom-grid article .carousel-media[data-slide-total]:not([data-slide-total="1"])')).length>=2);
    const transitions=await page.evaluate(()=>new Promise((resolve,reject)=>{
      const mediaNodes=Array.from(document.querySelectorAll('.showroom-grid article .carousel-media[data-slide-total]:not([data-slide-total="1"])')).slice(0,2);
      const events=mediaNodes.map(()=>[]);
      const observers=mediaNodes.map((media,i)=>{
        const observer=new globalThis.MutationObserver(()=>events[i].push(performance.now()));
        observer.observe(media,{attributes:true,attributeFilter:['data-slide-index']});
        return observer;
      });
      const timer=setInterval(()=>{
        if(events.every(group=>group.length>=2)){clearInterval(timer);observers.forEach(observer=>observer.disconnect());resolve(events);}
      },50);
      setTimeout(()=>{clearInterval(timer);observers.forEach(observer=>observer.disconnect());reject(new Error('Both in-view galleries should advance'));},8000);
    }));
    assert.ok(Math.abs(transitions[0][0]-transitions[1][0])>50);
    await page.getByRole('button',{name:'Filters',exact:true}).click();
    const filterDialog=page.getByRole('dialog',{name:'Filters and sorting'});
    await chooseOption(filterDialog.getByLabel('Availability',{exact:true}), 'Out of stock');
    await filterDialog.getByRole('button',{name:'Apply filters'}).click();
    await visible(other);
    assert.equal(await rice.count(),0);
  } finally {await page.close();}
});

test('editing a selling unit keeps input focus and preserves pack references', {timeout:60000}, async () => {
  const category = await Category.findOne({ slug: 'grocery' });
  const fixture = await Product.create({
    sku: 'BROWSER-UNIT-EDIT', name: 'Selling Unit Fixture', category: category.id, unit: 'piece',
    price: 5000, pricingMode: 'selling', multiUnitEnabled: true, variantSpecificUnits: true,
    variantsEnabled: true, variantType: 'size',
    variants: [{ key: 'regular', name: 'Regular', allowedUnitKeys: ['box-six'] }],
    sellingUnits: [{ key: 'box-six', name: 'Box', nameHi: 'डिब्बा', conversion: 6000, price: 27000 }],
    quantityOffersEnabled: true,
    quantityRules: [{ key: 'two-boxes', unitKey: 'box-six', minQuantity: 2000, value: 50000 }],
  });
  const admin = await browser.newPage({ viewport: {width:1366,height:900}, reducedMotion:'reduce' });
  try {
    await admin.goto(url + '/admin/products');
    await admin.getByLabel('Email',{exact:true}).fill(staff.email);
    await admin.getByLabel('Password',{exact:true}).fill(staff.password);
    await admin.getByRole('button',{name:'Sign in',exact:true}).click();
    await admin.getByRole('row',{name:/Selling Unit Fixture/}).getByRole('button',{name:'Edit',exact:true}).click();
    const form = admin.getByRole('dialog',{name:'Edit product',exact:true});
    const config = form.locator('#unified-product-config');
    if (await config.getAttribute('open') === null) await config.locator('summary').first().click();
    await form.getByRole('button',{name:'Packets / boxes (selling units)',exact:true}).click();
    await chooseOption(form.getByLabel('Unit type',{exact:true}), 'packet');
    const name = form.getByLabel('Selling unit name',{exact:true});
    await name.click();
    await admin.keyboard.press('ControlOrMeta+a');
    await admin.keyboard.type('Family box of six');
    assert.equal(await name.inputValue(),'Family box of six');
    assert.ok(await name.evaluate(input => input === document.activeElement));
    await form.getByRole('button',{name:'Save',exact:true}).click();
    await form.waitFor({state:'hidden'});
    const saved = await Product.findById(fixture.id).lean();
    assert.equal(saved.sellingUnits[0].name,'Family box of six');
    assert.equal(saved.sellingUnits[0].nameHi,'डिब्बा');
    assert.equal(saved.sellingUnits[0].key,'box-six');
    assert.equal(saved.quantityRules[0].unitKey,'box-six');
    assert.deepEqual(saved.variants[0].allowedUnitKeys,['box-six']);
  } finally {
    await admin.close();
  }
});

test('size-specific packs save in Admin and follow the selected storefront size', {timeout:90000}, async () => {
  const category = await Category.findOne({ slug: 'grocery' });
  const fixture = await Product.create({
    sku: 'BROWSER-SOAP', name: 'Pack Pricing Soap', category: category.id, unit: 'piece',
    netQuantity: 40, netUnit: 'g', price: 900, pricingMode: 'selling',
    multiUnitEnabled: true, autoPackPricing: true, variantSpecificUnits: true, baseAllowedUnitKeys: [],
    variantsEnabled: true, variantType: 'size',
    variants: [
      { key: 'medium', name: '85 g', price: 1800, isDefault: true, allowedUnitKeys: [] },
      { key: 'large', name: '100 g', price: 2500, allowedUnitKeys: ['small-pack', 'medium-pack'] },
    ],
    sellingUnits: [
      { key: 'small-pack', name: 'Piece', conversion: 12000, price: 10500 },
      { key: 'medium-pack', name: 'Piece', conversion: 12000, price: 12000 },
    ],
  });
  await transaction(async session => {
    for (const variant of ['', 'medium', 'large']) {
      await addStock(fixture, {variant, quantity: 24000}, {session, type: 'opening'});
    }
  });
  const admin = await browser.newPage({ viewport: {width:1366,height:900}, reducedMotion:'reduce' });
  const customerPage = await browser.newPage({ viewport: {width:390,height:844}, reducedMotion:'reduce' });
  try {
    await admin.goto(url + '/admin/products');
    await admin.getByLabel('Email',{exact:true}).fill(staff.email);
    await admin.getByLabel('Password',{exact:true}).fill(staff.password);
    await admin.getByRole('button',{name:'Sign in',exact:true}).click();
    await admin.getByRole('row',{name:/Pack Pricing Soap/}).getByRole('button',{name:'Edit',exact:true}).click();
    const form = admin.getByRole('dialog',{name:'Edit product',exact:true});
    const config = form.locator('#unified-product-config');
    if (await config.getAttribute('open') === null) await config.locator('summary').first().click();
    await form.getByRole('button',{name:'Packets / boxes (selling units)',exact:true}).click();
    const assignments = form.getByRole('group',{name:'Available sizes',exact:true});
    await assignments.nth(0).getByRole('checkbox',{name:'40 g (base size)',exact:true}).check();
    await assignments.nth(0).getByRole('checkbox',{name:'100 g',exact:true}).uncheck();
    await assignments.nth(1).getByRole('checkbox',{name:'85 g',exact:true}).check();
    await assignments.nth(1).getByRole('checkbox',{name:'100 g',exact:true}).uncheck();
    await form.getByRole('button',{name:'Save',exact:true}).click();
    await form.waitFor({state:'hidden'});
    const saved = await Product.findById(fixture.id).lean();
    assert.deepEqual(saved.baseAllowedUnitKeys,['small-pack']);
    assert.deepEqual(saved.variants.map(variant => variant.allowedUnitKeys),[['medium-pack'],[]]);
    const [base, medium, wrongSize] = await quoteItems([
      { product: fixture.id, variant: '', sellUnit: 'small-pack', quantity: 1000 },
      { product: fixture.id, variant: 'medium', sellUnit: 'medium-pack', quantity: 1000 },
      { product: fixture.id, variant: 'large', sellUnit: 'small-pack', quantity: 1000 },
    ], false);
    assert.equal(base.total,10500);
    assert.equal(medium.total,12000);
    assert.equal(wrongSize.active,false);

    await customerPage.goto(url);
    await customerPage.getByRole('button',{name:/^Product details.*Pack Pricing Soap$/}).click();
    const detail = customerPage.getByRole('dialog',{name:'Pack Pricing Soap',exact:true});
    const sizes = detail.getByRole('group',{name:'Pack size',exact:true});
    const packs = detail.getByRole('group',{name:'Buy by',exact:true});
    await visible(detail.getByText('₹9',{exact:true}));
    assert.equal(await sizes.getByRole('button',{name:'40 g',exact:true}).getAttribute('aria-pressed'),'true');
    assert.equal(await packs.getByRole('button').count(),1);
    await packs.getByRole('button',{name:/Pack of 12.*₹105/}).click();
    await visible(detail.getByRole('button',{name:'Buy single piece',exact:true}));
    await sizes.getByRole('button',{name:'85 g',exact:true}).click();
    await visible(detail.getByText('₹18',{exact:true}));
    assert.equal(await packs.getByRole('button',{name:/₹105/}).count(),0);
    await packs.getByRole('button',{name:/Pack of 12.*₹120/}).click();
    await detail.getByRole('button',{name:'Buy single piece',exact:true}).click();
    await visible(detail.getByText('₹18',{exact:true}));
    await sizes.getByRole('button',{name:'100 g',exact:true}).click();
    await visible(detail.getByText('₹25',{exact:true}));
    assert.equal(await packs.count(),0);
  } finally {
    await Promise.all([admin.close(), customerPage.close()]);
  }
});

test('grouped sizes and per-variant offers work in product edit and mobile storefront',{timeout:90000},async()=>{
  const category = await Category.findOne({slug:'grocery'});
  const fixture = await Product.create({
    sku:'BROWSER-LUX-SIZES', name:'Lux Glow Bathing Bar', category:category.id, unit:'piece', price:900,
    pricingMode:'selling', variantsEnabled:true, variantType:'size', variantSelectionRequired:true,
    variants:[
      {key:'jasmine',name:'Jasmine',sizeGroup:'Small',price:900},
      {key:'rose',name:'Rose',sizeGroup:'Small',price:1100},
      {key:'aloe',name:'Aloe',sizeGroup:'Small',price:1200},
      {key:'medium',name:'Medium',sizeGroup:'Medium',price:1800},
      {key:'large',name:'Large',sizeGroup:'Large',price:2500},
    ],
  });
  await transaction(async session=>{
    for (const {key} of fixture.variants) await addStock(fixture,{variant:key,quantity:24000},{session,type:'opening'});
  });
  const admin = await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'});
  const mobile = await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
  const screen = (name, locator) => process.env.BROWSER_SCREENSHOT_DIR
    ? locator.screenshot({path:path.join(process.env.BROWSER_SCREENSHOT_DIR,name+'.png')})
    : Promise.resolve();
  try {
    await admin.goto(url+'/admin/products');
    await admin.getByLabel('Email',{exact:true}).fill(staff.email);
    await admin.getByLabel('Password',{exact:true}).fill(staff.password);
    await admin.getByRole('button',{name:'Sign in',exact:true}).click();
    const productRow = admin.getByRole('row',{name:/Lux Glow Bathing Bar/});
    await visible(productRow);
    await screen('01-edit-product',productRow);
    await productRow.getByRole('button',{name:'Edit',exact:true}).click();
    const editor = admin.getByRole('dialog',{name:'Edit product',exact:true});
    const configuration = editor.locator('#unified-product-config');
    if (await configuration.getAttribute('open') === null) await configuration.locator('summary').first().click();
    const sizeSection = editor.locator('#upc-size-variants');
    await sizeSection.locator('summary').click();
    const sizeGroup = editor.getByRole('textbox',{name:'Size group',exact:true});
    assert.equal(await sizeGroup.first().inputValue(),'Small');
    await editor.getByLabel('Variant name',{exact:true}).nth(2).fill('Aloe Fresh');
    await screen('02-size-variants',sizeSection);
    const offerSection = editor.locator('#upc-quantity-pricing');
    await offerSection.locator('summary').click();
    await editor.getByRole('button',{name:'Add offer rule',exact:true}).click();
    await chooseOption(editor.getByLabel('Offer applies to',{exact:true}),'Small · Jasmine only');
    await editor.getByLabel('Minimum quantity',{exact:true}).fill('12');
    await editor.getByLabel('Offer total price ₹',{exact:true}).fill('105');
    await screen('03-quantity-offer',offerSection);
    await editor.getByRole('button',{name:'Save',exact:true}).click();
    await editor.waitFor({state:'hidden'});
    const saved = await Product.findById(fixture.id).lean();
    assert.equal(saved.quantityRules[0].variantKey,'jasmine');
    assert.equal(saved.variants[2].name,'Aloe Fresh');
    const quotes = await quoteItems(['jasmine','rose','medium','large'].map(variant=>({product:fixture.id,variant,quantity:12000})),false);
    assert.deepEqual(quotes.map(quote=>quote.total),[10500,13200,21600,30000]);

    await mobile.goto(url);
    const card = mobile.locator('.product-card').filter({hasText:'Lux Glow Bathing Bar'});
    await visible(card.getByText('₹9',{exact:true}));
    await card.getByRole('button',{name:/^Product details/}).click();
    const detail = mobile.getByRole('dialog',{name:'Lux Glow Bathing Bar',exact:true});
    const header = detail.locator('.dialog-heading, .mobile-screen-header');
    await visible(header.getByRole('button',{name:'Ask SIA about this product',exact:true}));
    const sizes = detail.getByRole('group',{name:'Size',exact:true});
    const options = detail.getByRole('group',{name:'Variant',exact:true});
    assert.equal(await sizes.getByRole('button',{pressed:true}).count(),0);
    await sizes.getByRole('button',{name:'Small',exact:true}).click();
    assert.equal(await options.getByRole('button').count(),3);
    await visible(detail.getByRole('button',{name:'Apply',exact:true}));
    await options.getByRole('button',{name:/Rose/}).click();
    await visible(detail.getByText('₹11',{exact:true}).first());
    assert.equal(await detail.getByRole('button',{name:'Apply',exact:true}).count(),0);
    await sizes.getByRole('button',{name:'Medium',exact:true}).click();
    assert.equal(await options.count(),0);
    await visible(detail.getByText('₹18',{exact:true}));
  } finally {
    await Promise.all([admin.close(),mobile.close()]);
  }
});

test('Owner pricing, public branding and notification preferences work across portals',{timeout:90000},async()=>{
  const context=await browser.newContext({viewport:{width:1366,height:900},colorScheme:'light',reducedMotion:'reduce'});
  await context.addInitScript(()=>{
    const g=globalThis;
    g.smartmartTest={tones:0,vibrations:0,prompts:0};
    Object.defineProperty(g,'AudioContext',{configurable:true,value:class{
      currentTime=1;state='running';destination={};
      resume(){return Promise.resolve();}
      close(){return Promise.resolve();}
      createOscillator(){return {frequency:{},connect:node=>node,start:()=>g.smartmartTest.tones++,stop(){},disconnect(){}};}
      createGain(){return {gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){},disconnect(){}};}
    }});
    Object.defineProperty(g.navigator,'vibrate',{configurable:true,value:()=>{g.smartmartTest.vibrations++;return true;}});
    Object.defineProperty(g,'Notification',{configurable:true,value:class{
      static permission='default';
      static requestPermission(){g.smartmartTest.prompts++;return Promise.resolve('denied');}
    }});
  });
  const admin=await context.newPage(),page=await context.newPage();
  admin.setDefaultTimeout(12000);page.setDefaultTimeout(12000);
  try {
    await admin.goto(url+'/admin/settings/branding');
    await admin.getByLabel('Email',{exact:true}).fill(staff.email);
    await admin.getByLabel('Password',{exact:true}).fill(staff.password);
    await admin.getByRole('button',{name:'Sign in',exact:true}).click();
    await visible(admin.getByRole('button',{name:'Store Branding & Footer',exact:true}));
    await admin.getByLabel('Store tagline',{exact:true}).fill('Your shelf, your store.');
    await admin.getByLabel('Public phone',{exact:true}).fill('+91 1234567890');
    await admin.getByLabel('Public email',{exact:true}).fill('public@browser.test');
    await admin.getByLabel('Frequently asked questions',{exact:true}).fill('Fixture question and approved answer.');
    await admin.getByRole('button',{name:'Save branding'}).click();
    await visible(admin.getByText('Store branding saved',{exact:true}));
    await capture(admin,'branding-settings');
    await admin.reload();
    assert.equal(await admin.getByLabel('Store tagline',{exact:true}).inputValue(),'Your shelf, your store.');
    await admin.locator('.sidebar').getByRole('link',{name:'Products',exact:true}).click();
    await admin.getByRole('button',{name:'Add product',exact:true}).click();
    const form=admin.getByRole('dialog',{name:'Add product'});
    await admin.waitForFunction(el=>/^SGS-\d{3,}$/.test(el.value),await form.getByLabel('SKU',{exact:true}).elementHandle());
    await form.getByLabel('Product name',{exact:true}).fill('Copper Bowl Offer');
    await chooseOption(form.getByLabel('Category',{exact:true}), 'Grocery');
    await form.getByLabel('Original MRP',{exact:true}).fill('499');
    await form.getByLabel('Selling price',{exact:true}).fill('399');
    assert.equal(await form.getByLabel('Discount percentage',{exact:true}).inputValue(),'20');
    await chooseOption(form.getByLabel('Price entry',{exact:true}), 'Calculate from discount %');
    await form.getByLabel('Discount percentage',{exact:true}).fill('25');
    assert.equal(await form.getByLabel('Selling price',{exact:true}).inputValue(),'374.25');
    await chooseOption(form.getByLabel('Price entry',{exact:true}), 'Enter selling price');
    await form.getByLabel('Selling price',{exact:true}).fill('399');
    await form.getByRole('button',{name:'Add to Offers',exact:true}).click();
    await form.getByRole('button',{name:'Add New arrival',exact:true}).click();
    await form.getByLabel('Quantity',{exact:true}).fill('3');
    const fixture=await sharp({create:{width:120,height:110,channels:3,background:'#af624f'}}).png().toBuffer();
    const [selection]=await Promise.all([admin.waitForEvent('filechooser'),form.getByRole('button',{name:'Upload image',exact:true}).first().click()]);
    await selection.setFiles({name:'test-image.png',mimeType:'image/png',buffer:fixture});
    await visible(form.getByRole('img',{name:'Image 1',exact:true}));
    await form.getByLabel('Original MRP',{exact:true}).scrollIntoViewIfNeeded();
    await capture(admin,'admin-product-pricing');
    await form.getByRole('button',{name:'Save',exact:true}).click();
    await visible(admin.getByRole('row',{name:/Copper Bowl Offer/}));
    await page.goto(url);
    const catalogue=page.locator('#products');
    await catalogue.getByRole('button',{name:'Offers',exact:true}).click();
    assert.equal(await page.locator('#offers').count(),0);
    const offer=catalogue.locator('.showroom-card').filter({hasText:'Copper Bowl Offer'});
    await offer.scrollIntoViewIfNeeded();
    assert.equal(await offer.locator('del').textContent(),'₹499');
    await visible(offer.getByText('₹399',{exact:true}));
    await visible(offer.getByText('20% OFF',{exact:true}));
    const savings=offer.getByText('Save ₹100',{exact:true});
    await visible(savings);
    const savingsFits=element=>element.getBoundingClientRect().bottom<=element.closest('.card-price').getBoundingClientRect().bottom+1;
    await page.waitForFunction(savingsFits,await savings.elementHandle());
    assert.equal(await offer.getByText('Illustrative image',{exact:true}).count(),0);
    assert.equal(await offer.getByRole('button',{name:'3D Preview',exact:true}).count(),0);
    await capture(page,'offers-and-product-cards');
    const gallery=await openGallery(offer,page,'Copper Bowl Offer');
    await gallery.getByRole('button',{name:'3D Preview',exact:true}).click();
    const preview=page.getByRole('dialog',{name:/Product view/});
    await visible(preview.getByText('Single-image perspective preview',{exact:true}));
    await preview.getByRole('button',{name:'Close',exact:true}).click();
    await gallery.getByRole('button',{name:'Close',exact:true}).click();
    const footer=page.locator('.store-footer');
    await footer.scrollIntoViewIfNeeded();
    await visible(footer.getByText("Anurag Code's",{exact:true}));
    assert.equal(await footer.getByRole('link',{name:'public@browser.test'}).getAttribute('href'),'mailto:public@browser.test');
    assert.equal(await footer.getByRole('link',{name:'+91 1234567890'}).getAttribute('href'),'tel:+911234567890');
    assert.equal(await footer.getByRole('link',{name:'LinkedIn'}).count(),0);
    await capture(page,'ivory-footer');
    await footer.getByRole('button',{name:'Frequently asked questions'}).click();
    await visible(page.getByText('Fixture question and approved answer.',{exact:true}));
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'Change theme'}).click();
    await footer.scrollIntoViewIfNeeded();
    await capture(page,'royal-footer');
    await page.setViewportSize({width:390,height:844});
    await visible(offer.getByText('₹399',{exact:true}));
    await visible(offer.locator('del'));
    await footer.scrollIntoViewIfNeeded();
    assert.ok(await noOverflow(page));
    await capture(page,'mobile-footer');
    await appNav(page).getByRole('button',{name:'Categories',exact:true}).click();
    await page.locator('#categories').getByRole('button',{name:'Grocery',exact:true}).click();
    await visible(page.locator('#products').getByRole('heading',{name:'Grocery',exact:true}));
    await admin.getByRole('button',{name:/^Notifications(?: \d+ unread)?$/}).click();
    await admin.getByRole('dialog',{name:'Notification center'}).getByRole('link',{name:'Preferences',exact:true}).click();
    const owner=admin.locator('section.admin-panel').filter({has:admin.getByRole('heading',{name:'Store-wide defaults',exact:true})});
    const personal=admin.locator('section.admin-panel').filter({has:admin.getByRole('heading',{name:'My preferences',exact:true})});
    assert.equal(await admin.evaluate(()=>globalThis.smartmartTest.prompts),0);
    await owner.getByLabel('Allow staff browser notifications').check();
    await owner.getByRole('button',{name:'Save store defaults'}).click();
    await visible(admin.getByText('Store defaults saved',{exact:true}));
    await personal.getByRole('button',{name:'Enable browser notifications'}).click();
    await visible(personal.getByText(/Browser notifications were denied/));
    assert.equal(await admin.evaluate(()=>globalThis.smartmartTest.prompts),1);
    await personal.getByLabel('Enable notification sounds').check();
    await personal.getByRole('slider',{name:/Master volume/}).press('ArrowRight');
    await personal.getByRole('button',{name:'Test Success Sound'}).click();
    await personal.getByRole('button',{name:'Test Vibration'}).click();
    assert.ok(await admin.evaluate(()=>globalThis.smartmartTest.tones>0&&globalThis.smartmartTest.vibrations>0));
    await personal.getByRole('button',{name:'Save preferences'}).click();
    await visible(admin.getByText('Notification preferences saved',{exact:true}));
    await capture(admin,'notification-preferences');
    await admin.reload();
    assert.equal(await personal.getByLabel('Enable notification sounds').isChecked(),true);
    await personal.getByRole('button',{name:'Mute All'}).click();
    assert.equal(await personal.getByLabel('Enable notification sounds').isChecked(),false);

    await visible(admin.getByRole('button',{name:'Notifications & Sound',exact:true}));
    const testProduct=await Product.findOne({name:'Copper Bowl Offer'}).lean();
    assert.match(testProduct.sku,/^SGS-\d{3,}$/);
    const incoming=await page.request.post(url+'/api/v1/catalog/requests',{data:{contact:{name:'Fixture Shopper'},items:[{product:String(testProduct._id),quantity:1000}]}});
    assert.equal(incoming.status(),201);
    await visible(admin.locator('.toast-rich').getByText(/Fixture Shopper submitted a shopping request/));
    assert.equal((await Product.findById(testProduct._id)).quantity,3000);

    await admin.getByRole('button',{name:/^Notifications(?: \d+ unread)?$/}).click();
    const inbox=admin.getByRole('dialog',{name:'Notification center'});
    await visible(inbox.getByRole('button',{name:'Mark All as Read'}));
    await capture(admin,'notification-center');
    await inbox.getByRole('button',{name:'Mark as Read',exact:true}).first().click();
    const markAll=inbox.getByRole('button',{name:'Mark All as Read'});
    if(await markAll.isVisible())await markAll.click();
    await markAll.waitFor({state:'hidden'});
    const notice=inbox.locator('li').filter({hasText:'Fixture Shopper'}).first();
    await visible(notice.getByRole('link',{name:'View Request'}));
    const ticket=await incoming.json();
    await notice.getByRole('link',{name:'Open in POS'}).click();
    await visible(admin.getByText('In Billing · '+ticket.code,{exact:true}));
  } finally {await context.close();}
});

test('guest login reminder, bag transfer, private pass, automatic POS and tablet reset',{timeout:120000},async()=>{
  const context=await browser.newContext({viewport:{width:1024,height:768},colorScheme:'light',reducedMotion:'reduce',acceptDownloads:true});
  const admin=await context.newPage(),kiosk=await context.newPage();
  admin.setDefaultTimeout(12000);
  kiosk.setDefaultTimeout(12000);
  try{
    const registration=await fetch(url+'/api/v1/customer/register',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(customer),
    });
    assert.ok([201,409].includes(registration.status));
    await admin.goto(url+'/admin/settings/customer-shopping');
    await admin.getByLabel('Email',{exact:true}).fill(staff.email);
    await admin.getByLabel('Password',{exact:true}).fill(staff.password);
    await admin.getByRole('button',{name:'Sign in',exact:true}).click();
    await visible(admin.getByRole('button',{name:'Customer Shopping Controls',exact:true}));
    const loginCard=admin.getByRole('button',{name:'Login & Popup Settings',exact:true});
    const allow=admin.getByRole('radio',{name:'Allow Guest Shopping'});
    const reminderSetting=admin.getByRole('switch',{name:'Enable Login Reminder'});
    await allow.check();
    await admin.getByRole('switch',{name:'Enable Billing Pass Scanning'}).check();
    await admin.getByRole('switch',{name:'Require Mobile Number'}).check();
    const save=async()=>{
      await admin.getByRole('button',{name:'Save shopping controls'}).click();
      await visible(admin.locator('.toast-rich').getByText('Shopping controls saved',{exact:true}).last());
    };
    await save();
    await loginCard.click();
    await reminderSetting.check();
    assert.equal(await admin.getByLabel('Login reminder delay (seconds)').inputValue(),'5');
    const saveLogin=async()=>{
      await admin.getByRole('button',{name:'Save login settings'}).click();
      await visible(admin.locator('.toast-rich').getByText('Login settings saved',{exact:true}).last());
    };
    await saveLogin();
    await capture(admin,'shopping-controls');
    await kiosk.clock.install();
    await kiosk.goto(url);
    await visible(kiosk.getByRole('heading',{name:'Discover products'}));
    const reminder=kiosk.getByRole('dialog',{name:'Welcome to Surya General Store'});
    assert.equal(await reminder.count(),0);
    await openAccount(kiosk);
    await kiosk.getByRole('dialog',{name:'Account'}).getByRole('button',{name:'My Bills',exact:true}).click();
    await kiosk.clock.fastForward(5400);
    assert.equal(await reminder.count(),0);
    await kiosk.getByRole('dialog',{name:'My Bills'}).getByRole('button',{name:'Close',exact:true}).click();
    await kiosk.clock.runFor(650);
    await visible(reminder);
    await capture(kiosk,'login-reminder');
    await reminder.getByRole('button',{name:'Continue as Guest'}).click();
    await kiosk.clock.fastForward(5500);
    assert.equal(await reminder.count(),0);
    await kiosk.clock.runFor(5200);
    assert.equal(await reminder.count(),0);
    await kiosk.reload();
    await visible(kiosk.getByRole('heading',{name:'Discover products'}));
    await kiosk.clock.runFor(5700);
    await visible(reminder);
    await reminder.getByRole('button',{name:'Close',exact:true}).click();
    await kiosk.clock.runFor(5200);
    assert.equal(await reminder.count(),0);
    await reminderSetting.uncheck();
    await saveLogin();
    const rice=kiosk.locator('#products .showroom-card').filter({hasText:'Aged Basmati Rice'});
    const detail=kiosk.getByRole('dialog',{name:'Aged Basmati Rice',exact:true});
    const add=async()=>{
      await rice.getByRole('button',{name:/^Product details.*Aged Basmati Rice$/}).click();
      await detail.getByRole('button',{name:'Add to bag'}).click();
      await visible(kiosk.getByRole('button',{name:'Shopping bag 1',exact:true}));
    };
    await add();
    await appSignIn(kiosk);
    await signInWithMobile(kiosk);
    await mobileAccount(kiosk,true);
    await visible(kiosk.getByRole('button',{name:'Shopping bag 1',exact:true}));
    await openAccount(kiosk);
    await kiosk.getByRole('dialog',{name:'Account',exact:true}).getByRole('button',{name:customer.name,exact:true}).click();
    await kiosk.getByRole('button',{name:'Log out',exact:true}).click();
    await mobileAccount(kiosk,false);
    await visible(kiosk.getByRole('button',{name:'Shopping bag 0',exact:true}));
    assert.equal((await kiosk.request.get(url+'/api/v1/auth/session',{headers:{'X-Store-Portal':'customer'}})).status(),200);
    await add();
    await rice.getByRole('button',{name:'Add to favourites'}).click();
    await kiosk.getByRole('button',{name:'Shopping bag 1',exact:true}).click();
    await kiosk.getByRole('button',{name:'Create Billing Pass'}).click();
    await kiosk.getByLabel('Customer full name').fill('Private Shopper');
    await kiosk.getByLabel('Mobile number',{exact:true}).fill('1122334455');
    await kiosk.getByRole('button',{name:'Create shopping pass'}).click();
    await visible(kiosk.getByRole('alert').getByText('Enter a valid Indian mobile number.'));
    await kiosk.getByLabel('Mobile number',{exact:true}).fill('+91 98765 43210');
    await kiosk.getByRole('button',{name:'Create shopping pass'}).click();
    const pass=kiosk.getByRole('dialog',{name:'Your shopping pass'});
    await visible(pass.getByRole('img',{name:/CODE 128 barcode/}));
    await visible(pass.getByText('+91 ••••••3210',{exact:true}));
    assert.equal(await pass.getByText('9876543210',{exact:true}).count(),0);
    const reference=await pass.locator('.billing-pass-reference strong').textContent();
    await capture(kiosk,'guest-shopping-pass');
    await downloadBill(kiosk,pass.getByRole('button',{name:'Download Shopping Summary'}),'shopping-summary');
    await kiosk.evaluate(()=>{globalThis.print=()=>{document.body.dataset.printed='yes';};});
    await pass.getByRole('button',{name:'Print shopping pass'}).click();
    assert.equal(await kiosk.locator('body').getAttribute('data-printed'),'yes');
    await kiosk.emulateMedia({media:'print'});
    const printArea=kiosk.locator('.print-document .shopping-pass');
    await visible(printArea.locator('svg.billing-pass-barcode'));
    assert.equal(await printArea.locator('button').count(),0);
    await assertSinglePrintPage(kiosk,'printed-shopping-pass');
    await kiosk.emulateMedia({media:'screen'});
    await pass.getByRole('button',{name:'Done',exact:true}).click();
    await appSignIn(kiosk);
    await signInWithMobile(kiosk);
    await mobileAccount(kiosk,true);
    await admin.getByRole('link',{name:'Point of sale',exact:true}).click();
    await admin.getByRole('button',{name:'Pending Shopping Requests'}).press('Enter');
    const pending=admin.getByRole('dialog',{name:'Shopping requests',exact:true});
    await pending.getByRole('textbox',{name:'Name, mobile or billing reference'}).fill('9876543210');
    await pending.getByRole('button',{name:'Search shopping requests'}).click();
    const request=admin.getByRole('row').filter({hasText:'Private Shopper'});
    await visible(request.getByText('Private Shopper',{exact:true}));
    await request.getByRole('button',{name:'Open in POS'}).click();
    await visible(admin.getByText('In Billing · '+reference,{exact:true}));
    await visible(admin.getByText('9876543210',{exact:true}));
    await capture(admin,'guest-pos-bill');
    assert.equal((await Product.findOne({sku:'BROWSER-RICE'})).quantity,3000);
    await admin.getByLabel('Qty',{exact:true}).fill('2');
    await admin.getByRole('button',{name:'Complete sale'}).click();
    await visible(admin.getByRole('dialog',{name:'Payment successful'}));
    assert.equal((await Product.findOne({sku:'BROWSER-RICE'})).quantity,1000);
    const guestInvoice=await Sale.findOne({requestCode:reference}).select('number').lean();
    assert.ok(guestInvoice);
    await kiosk.clock.runFor(5700);
    await mobileAccount(kiosk,true);
    await openAccount(kiosk);
    await kiosk.getByRole('dialog',{name:'Account'}).getByRole('button',{name:'My Bills',exact:true}).click();
    const bills=kiosk.getByRole('dialog',{name:'My Bills'});
    const guestBill=bills.getByRole('listitem').filter({hasText:guestInvoice.number});
    await visible(guestBill.getByText('Paid',{exact:true}));
    await capture(kiosk,'my-bills');
    await downloadBill(kiosk,guestBill.getByRole('button',{name:'Download PDF',exact:true}),'final-invoice');
    await kiosk.reload();
    await openAccount(kiosk);
    await kiosk.getByRole('dialog',{name:'Account'}).getByRole('button',{name:'My Bills',exact:true}).click();
    await bills.getByText(guestInvoice.number,{exact:true}).waitFor({state:'detached'});
    await bills.getByRole('button',{name:'Close',exact:true}).click();
    await openAccount(kiosk);
    await kiosk.getByRole('dialog',{name:'Account',exact:true}).getByRole('button',{name:customer.name,exact:true}).click();
    await kiosk.getByRole('button',{name:'Log out',exact:true}).click();
    await mobileAccount(kiosk,false);
    await admin.getByRole('dialog',{name:'Payment successful'}).getByRole('button',{name:'Close',exact:true}).click();
    await staffLink(admin,'Customer Experience','Settings');
    await admin.getByRole('button',{name:'Customer Shopping Controls',exact:true}).click();
    await admin.getByRole('radio',{name:'Require Customer Login'}).check();
    await save();
    await rice.getByRole('button',{name:/^Product details.*Aged Basmati Rice$/}).click();
    await detail.getByRole('button',{name:'Add to bag'}).click();
    const login=kiosk.getByRole('dialog',{name:'Customer sign in'});
    await visible(login);
    await signInWithMobile(login);
    await visible(kiosk.getByRole('button',{name:'Shopping bag 1',exact:true}));
  }finally{await context.close();}
});

test('free WhatsApp sharing opens the correct chat and shares the existing PDF without changing the sale',{timeout:65000},async()=>{
  const context=await browser.newContext({viewport:{width:1366,height:900},colorScheme:'light',reducedMotion:'reduce',acceptDownloads:true});
  const admin=await context.newPage();
  const initialSales=await Sale.countDocuments();
  const product=await Product.findOne({sku:'BROWSER-RICE'});
  try{
    await context.route('https://wa.me/**',route=>route.fulfill({body:'Fixture chat',contentType:'text/plain'}));
    await admin.addInitScript(()=>{
      const native=globalThis.sessionStorage.getItem('fixtureNativeShare')==='yes';
      Object.defineProperty(navigator,'canShare',{configurable:true,value:({files})=>files[0]?.type==='application/pdf'});
      Object.defineProperty(navigator,'share',{configurable:true,value:native?async ({files,text})=>{
        const signature=await files[0].slice(0,5).text();
        globalThis.sharedInvoice={name:files[0].name,text,signature};
      }:undefined});
      globalThis.print=()=>{document.body.dataset.printed='yes';};
    });
    await admin.goto(url+'/admin/pos');
    await admin.getByLabel('Email',{exact:true}).fill(staff.email);
    await admin.getByLabel('Password',{exact:true}).fill(staff.password);
    await admin.getByRole('button',{name:'Sign in',exact:true}).click();
    await visible(admin.getByRole('heading',{name:'Point of sale'}));
    await admin.getByLabel('Scan barcode or SKU').fill('BROWSER-RICE');
    await admin.getByRole('button',{name:'Add scanned product'}).click();
    await admin.getByText('WhatsApp invoice (optional)',{exact:true}).click();
    await admin.getByLabel('Invoice customer name').fill('Sharing Shopper');
    await admin.getByLabel('WhatsApp mobile number',{exact:true}).fill('09876543210');
    await admin.getByRole('button',{name:'Complete sale'}).click();
    const receipt=admin.getByRole('dialog',{name:'Payment successful'});
    await visible(receipt.getByText('Sharing Shopper',{exact:true}));
    await visible(receipt.getByText('+919876543210',{exact:true}));
    const sale=await Sale.findOne({'buyer.name':'Sharing Shopper'});
    assert.ok(sale);
    assert.equal(sale.whatsapp,undefined);
    assert.equal((await Product.findById(product._id)).quantity,product.quantity-1000);
    const checkChat=async dialog=>{
      const link=dialog.getByRole('link',{name:'Send Bill on WhatsApp'});
      const [popup]=await Promise.all([admin.waitForEvent('popup'),link.click()]);
      await popup.waitForURL('https://wa.me/**');
      const target=new URL(popup.url());
      assert.equal(target.pathname,'/919876543210');
      const text=target.searchParams.get('text');
      for(const entry of ['Sharing Shopper',sale.invoice.name,sale.number,'₹150'])assert.ok(text.includes(entry));
      await popup.close();
    };
    await checkChat(receipt);
    assert.equal(await receipt.getByRole('button',{name:'Share PDF from this device'}).count(),0);
    const [download]=await Promise.all([admin.waitForEvent('download'),receipt.getByRole('link',{name:'Download PDF'}).click()]);
    assert.equal(download.suggestedFilename(),sale.number+'.pdf');
    assert.equal(await download.failure(),null);
    await receipt.getByRole('button',{name:'Print Invoice'}).click();
    assert.equal(await admin.locator('body').getAttribute('data-printed'),'yes');
    await assertSinglePrintPage(admin,'printed-invoice');
    await capture(admin,'free-share-payment');
    await receipt.getByRole('button',{name:'Close',exact:true}).click();
    await staffLink(admin,'Sales & returns','Sales & reports');
    const row=admin.getByRole('row').filter({hasText:sale.number});
    const icons=row.getByRole('group',{name:'Invoice actions'});
    await visible(icons.getByRole('button',{name:'View invoice',exact:true}));
    assert.equal(await icons.innerText(),'');
    assert.ok((await row.boundingBox()).height<100);
    assert.ok((await icons.boundingBox()).height<=44);
    await capture(admin,'compact-invoice-actions');
    const [historyPdf]=await Promise.all([admin.waitForEvent('download'),icons.getByRole('link',{name:'Download PDF',exact:true}).click()]);
    assert.equal(historyPdf.suggestedFilename(),sale.number+'.pdf');
    await admin.evaluate(()=>delete document.body.dataset.printed);
    await icons.getByRole('button',{name:'Print bill',exact:true}).click();
    await admin.waitForFunction(()=>document.body.dataset.printed==='yes');
    await assertSinglePrintPage(admin,'printed-sales-history-invoice');
    await admin.getByRole('dialog',{name:'Sale receipt'}).getByRole('button',{name:'Close',exact:true}).click();
    await row.getByRole('button',{name:'Share on WhatsApp',exact:true}).click();
    const historyShare=admin.getByRole('dialog',{name:'Share invoice'});
    await checkChat(historyShare);
    await admin.setViewportSize({width:390,height:844});
    await admin.emulateMedia({colorScheme:'dark'});
    await admin.evaluate(()=>globalThis.sessionStorage.setItem('fixtureNativeShare','yes'));
    await admin.reload();
    await row.getByRole('button',{name:'Share on WhatsApp',exact:true}).click();
    await historyShare.getByRole('button',{name:'Share PDF from this device',exact:true}).click();
    await admin.waitForFunction(()=>!!globalThis.sharedInvoice);
    const shared=await admin.evaluate(()=>globalThis.sharedInvoice);
    assert.equal(shared.signature,'%PDF-');
    assert.equal(shared.name,sale.number+'.pdf');
    assert.match(shared.text,/Sharing Shopper/);
    await admin.locator('html.dark').waitFor({state:'attached'});
    assert.ok(await noOverflow(admin));
    await capture(admin,'free-share-mobile');
    await admin.evaluate(()=>Object.defineProperty(navigator,'share',{configurable:true,value:async()=>{throw new DOMException('Blocked','NotAllowedError');}}));
    await historyShare.getByRole('button',{name:'Share PDF from this device',exact:true}).click();
    await visible(historyShare.getByRole('alert'));
    assert.match(await historyShare.getByRole('alert').textContent(),/Download the PDF and attach it/);
    await historyShare.getByRole('button',{name:'Close',exact:true}).click();
    const preferences=await admin.request.put(url+'/api/v1/admin/whatsapp-billing',{data:{mode:'disabled',pdf:true,retry:true,english:'',hindi:''}});
    assert.equal(preferences.status(),200);
    await admin.reload();
    await visible(row.getByText('Disabled',{exact:true}));
    assert.equal(await row.getByRole('button',{name:'Share on WhatsApp'}).count(),0);
    await row.getByRole('button',{name:'View invoice',exact:true}).click();
    await visible(admin.getByRole('dialog',{name:'Sale receipt'}).getByRole('link',{name:'Download PDF'}));
    assert.equal(await Sale.countDocuments(),initialSales+1);
    assert.equal((await Product.findById(product._id)).quantity,product.quantity-1000);
    assert.equal((await Sale.findById(sale._id)).whatsapp,undefined);
  }finally{await context.close();}
});

test('uniform cards, sticky product close controls, and compact theme-aware footer',{timeout:65000},async()=>{
  const page=await browser.newPage({viewport:{width:1440,height:900},colorScheme:'light',reducedMotion:'reduce'});
  page.setDefaultTimeout(12000);
  try{
    await Product.updateOne({sku:'BROWSER-RICE'},{$set:{description:'Fixture product description. '.repeat(180)}});
    const fixture=await Product.findOne({sku:'BROWSER-RICE'}).lean();
    await Product.create([
      {sku:'BROWSER-CARD-SIZE',name:'Extra long product title for the responsive catalogue',category:fixture.category,
        unit:'piece',price:23700,mrp:29700,images:['/media/grocery-3.svg']},
      {sku:'BROWSER-CARD-SECOND',name:'Second row product',category:fixture.category,
        unit:'piece',price:12400,images:['/media/grocery-4.svg']},
    ]);
    await page.goto(url);
    const grid=page.locator('#products .showroom-grid');
    for(const [width,height] of [[1440,900],[1024,768],[800,1024],[390,844]]){
      await page.setViewportSize({width,height});
      await grid.scrollIntoViewIfNeeded();
      assert.ok(await noOverflow(page),'Horizontal overflow at '+width);
      const dimensions=await grid.locator('.showroom-card').evaluateAll(cards=>cards.map(card=>[card.clientWidth,card.clientHeight]));
      assert.ok(dimensions.length>=3);
      assert.ok(dimensions.every(([w,h])=>Math.abs(w-dimensions[0][0])<=1&&h===dimensions[0][1]),JSON.stringify(dimensions));
    }
    const rice=grid.locator('.showroom-card').filter({hasText:'Aged Basmati Rice'});
    await rice.scrollIntoViewIfNeeded();
    const button=rice.getByRole('button',{name:/Product details/});
    await button.scrollIntoViewIfNeeded();
    await button.evaluate(element=>element.addEventListener('pointerdown',()=>{
      document.body.dataset.detailScroll=String(globalThis.scrollY);
      document.body.dataset.detailAnchor=String(element.getBoundingClientRect().top);
    },{once:true}));
    await button.click();
    const before=Number(await page.locator('body').getAttribute('data-detail-scroll'));
    const anchor=Number(await page.locator('body').getAttribute('data-detail-anchor'));
    const detail=page.getByRole('dialog',{name:'Aged Basmati Rice'});
    await visible(detail);
    const close=detail.getByRole('button',{name:'Close',exact:true});
    const initial=(await close.boundingBox()).y;
    assert.equal(await page.locator('html').evaluate(node=>getComputedStyle(node).overflowY),'hidden');
    await detail.locator('.dialog-scroll').evaluate(node=>{node.scrollTop=node.scrollHeight;});
    assert.ok(await detail.locator('.dialog-scroll').evaluate(node=>node.scrollTop>0));
    assert.equal((await close.boundingBox()).y,initial);
    assert.ok(Math.abs(await button.evaluate(element=>element.getBoundingClientRect().top)-anchor)<=1);
    await capture(page,'mobile-details-sticky-close');
    await page.keyboard.press('Escape');
    await detail.waitFor({state:'hidden'});
    await page.waitForFunction(top=>Math.abs(globalThis.scrollY-top)<=1,before,{timeout:3000});
    await page.setViewportSize({width:1024,height:768});
    await button.click();
    const left=await detail.locator('.carousel-media').boundingBox(),right=await detail.locator('.detail-info').boundingBox();
    assert.ok(left.width/(left.width+right.width)>.62);
    await capture(page,'landscape-product-detail');
    await page.keyboard.press('Escape');
    await page.setViewportSize({width:1440,height:900});
    const footer=page.locator('.store-footer');
    assert.ok((await footer.boundingBox()).height<410);
    await footer.scrollIntoViewIfNeeded();
    const docGap=await page.evaluate(()=>document.documentElement.scrollHeight-(globalThis.scrollY+document.querySelector('.store-footer').getBoundingClientRect().bottom));
    assert.ok(docGap<=2,'Unexpected gap below footer: '+docGap);
    await capture(page,'light-footer');
    await page.getByRole('button',{name:'Change theme'}).click();
    await footer.scrollIntoViewIfNeeded();
    await capture(page,'dark-footer');
    await page.evaluate(()=>globalThis.scrollTo(0,0));
    await page.locator('#categories .category-card').first().click();
    const pagedGrid=page.locator('#products .showroom-grid-paginated');
    await pagedGrid.waitFor({state:'visible'});
    const desktopCols=await pagedGrid.evaluate(el=>{
      const s=getComputedStyle(el);
      return { cols:s.gridTemplateColumns.split(' ').length, overflowX:el.scrollWidth-el.clientWidth };
    });
    assert.ok(desktopCols.cols >= 6, 'Expected at least six compact columns at 1440px');
    assert.ok(desktopCols.overflowX<=1,'Paginated grid overflowed horizontally: '+desktopCols.overflowX);
  }finally{await page.close();}
});

test('multi-unit selling, pack pricing, offer hints, and POS multi-unit checkout work in browser',{timeout:95000},async()=>{
  const context=await browser.newContext({viewport:{width:1280,height:860},colorScheme:'dark'});
  const page=await context.newPage();
  const admin=await context.newPage();
  page.setDefaultTimeout(12000);
  admin.setDefaultTimeout(12000);
  try{
    await StoreSettings.updateOne({key:'store'},{$set:{'customerExperience.mode':'shopping','customerExperience.qrCheckout':true,'customerExperience.guestShopping':true,'customerExperience.shoppingBag':true,taxEnabled:false}});
    await admin.goto(url+'/admin/login');
    await admin.getByLabel('Email').fill(staff.email);
    await admin.getByLabel('Password',{exact:true}).fill(staff.password);
    await admin.getByRole('button',{name:'Sign in'}).click();
    await admin.waitForURL('**/admin**');
    await admin.locator('.sidebar').getByRole('link',{name:'Products',exact:true}).click();
    await admin.getByRole('button',{name:'Add product',exact:true}).click();
    const form=admin.getByRole('dialog',{name:'Add product'});
    await form.getByLabel('Product name',{exact:true}).fill('Surya Herbal Shampoo');
    await chooseOption(form.getByLabel('Category',{exact:true}), 'Grocery');
    await form.getByLabel('Selling price',{exact:true}).fill('2');
    const unitSection=form.locator('details').filter({hasText:'Selling Units & Quantity Pricing'});
    await unitSection.locator('summary').click();
    await unitSection.getByLabel('Enable multi-unit selling').check();
    await unitSection.getByRole('button',{name:'Add more selling units'}).click();
    await unitSection.getByLabel('Pack selling price').fill('25');
    await unitSection.getByLabel('Pack barcode (optional)').fill('890777700016');
    await unitSection.getByLabel('Opening sealed Mala').fill('10');
    await form.getByLabel('Quantity',{exact:true}).fill('5');
    await form.getByRole('button',{name:'Save',exact:true}).click();
    await visible(admin.getByRole('row',{name:/Surya Herbal Shampoo/}));

    await page.goto(url);
    const card=page.locator('#products .showroom-card').filter({hasText:'Surya Herbal Shampoo'});
    await visible(card);
    await card.getByRole('button',{name:/^(?:View details|Product details)/}).click();
    const detail=page.getByRole('dialog',{name:'Surya Herbal Shampoo'});
    const units=detail.locator('.detail-unit-options');
    await units.getByRole('button',{name:/Mala \(16 piece\)/}).click();
    const price=detail.locator('.detail-price-box');
    await visible(price.getByText('₹25',{exact:true}));
    await visible(price.getByText('Save ₹7',{exact:true}));
    await detail.getByRole('button',{name:'Add to bag',exact:true}).click();
    await detail.waitFor({state:'hidden'});
    await visible(page.getByRole('button',{name:'Shopping bag 1',exact:true}));
    await card.getByRole('button',{name:/Add to bag/}).click();
    await visible(page.getByRole('button',{name:'Shopping bag 2',exact:true}));
    await page.getByRole('button',{name:'Shopping bag 2',exact:true}).click();
    const bag=page.getByRole('dialog',{name:'Your shopping bag'});
    await visible(bag.getByText('Mala (16 piece)',{exact:true}));
    await visible(bag.getByText('₹27',{exact:true}));
    await bag.getByRole('button',{name:'Close',exact:true}).click();
    await page.setViewportSize({width:390,height:844});
    assert.ok(await noOverflow(page));
    await page.setViewportSize({width:800,height:1024});
    assert.ok(await noOverflow(page));

    await admin.locator('.sidebar').getByRole('link',{name:'Point of sale',exact:true}).click();
    await admin.getByLabel('Scan barcode or SKU').fill('890777700016');
    await admin.getByRole('button',{name:'Add scanned product'}).click();
    await visible(admin.getByText(/Mala \(16 piece\)/));
    await visible(admin.locator('.bill-totals .grand-total').getByText('₹25',{exact:true}));
    await admin.getByRole('button',{name:'Complete sale'}).click();
    await visible(admin.getByRole('dialog',{name:'Payment successful'}));
    const savedProduct=await Product.findOne({name:'Surya Herbal Shampoo'}).lean();
    assert.equal(savedProduct.quantity,149000);
  }finally{await context.close();}
});
