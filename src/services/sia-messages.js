const messages = {
  greeting: ['Namaste! I’m SIA, Surya General Store’s virtual shopping assistant. I can find products, check prices and shades, or open parts of the store.', 'नमस्ते! मैं SIA हूँ, सूर्या जनरल स्टोर की वर्चुअल शॉपिंग सहायक। मैं उत्पाद, कीमत और शेड ढूँढ सकती हूँ और स्टोर में सही जगह खोल सकती हूँ।', 'Namaste! Main SIA hoon, Surya General Store ki virtual assistant. Main products, price aur shade dhoondh sakti hoon aur store ka section khol sakti hoon.'],
  privacy: ['For your privacy, please remove phone numbers, passwords, codes and other personal details. I only need the product name or your shopping question.', 'अपनी गोपनीयता के लिए फ़ोन नंबर, पासवर्ड, कोड और निजी जानकारी हटाकर पूछें। मुझे केवल उत्पाद का नाम या खरीदारी का सवाल चाहिए।', 'Phone number, password, code aur private details hata kar poochhiye. Mujhe bas product ka naam ya shopping ka sawaal chahiye.'],
  missing: ['I couldn’t confirm a matching product in the current catalogue. Try the brand, product or shade name, or broaden your filters.', 'मौजूदा कैटलॉग में इस जानकारी से कोई उत्पाद नहीं मिला। ब्रांड, उत्पाद या शेड का नाम लिखें या फ़िल्टर कम करें।', 'Current catalogue mein matching product nahi mila. Brand, product ya shade ka naam likhiye, ya filters kam kijiye.'],
  hidden: ['Prices are hidden in this showroom. I can still help find products by name or category.', 'इस शोरूम में कीमतें छिपी हैं। मैं नाम या श्रेणी से उत्पाद ढूँढ सकती हूँ।', 'Is showroom mein prices hidden hain. Main naam ya category se products dhoondh sakti hoon.'],
  signIn: ['Please sign in to browse the catalogue.', 'कैटलॉग देखने के लिए लॉग इन करें।', 'Catalogue dekhne ke liye login kijiye.'],
  options: ['I found these catalogue matches.', 'कैटलॉग में ये विकल्प मिले।', 'Catalogue mein ye options mile.'],
  choose: ['Which product do you mean? Choose a product below.', 'आप कौन-सा उत्पाद चाहते हैं? नीचे से चुनें।', 'Kaunsa product chahiye? Neeche se chuniye.'],
  compare: ['Here are the available catalogue details for comparison.', 'तुलना के लिए कैटलॉग की जानकारी नीचे है।', 'Compare karne ke liye catalogue details neeche hain.'],
  stopped: ['That section is unavailable in the current store mode.', 'वर्तमान स्टोर मोड में यह सेक्शन उपलब्ध नहीं है।', 'Current store mode mein ye section available nahi hai.'],
  checkout: ['The store checkout handles order confirmation and payment. I can open your shopping bag.', 'ऑर्डर की पुष्टि और भुगतान स्टोर के चेकआउट में होते हैं। मैं आपका शॉपिंग बैग खोल सकती हूँ।', 'Order confirmation aur payment store checkout mein hote hain. Main shopping bag khol sakti hoon.'],
  noContact: ['The store hasn’t published this information. Open customer support for more help.', 'स्टोर ने यह जानकारी प्रकाशित नहीं की है। मदद के लिए ग्राहक सहायता खोलें।', 'Store ne ye information publish nahi ki hai. Help ke liye customer support kholiye.'],
  budgetKit: ['Here’s an in-stock makeup set within your budget.', 'आपके बजट में यह मेकअप सेट स्टॉक में है।', 'Aapke budget mein ye makeup set stock mein hai.'],
  unknownFinish: ['I can only confirm a finish or undertone when it’s listed in the catalogue.', 'फ़िनिश या अंडरटोन की पुष्टि तभी हो सकती है जब वह कैटलॉग में दर्ज हो।', 'Finish ya undertone tabhi confirm ho sakta hai jab catalogue mein diya ho.'],
  medical: ['I can check the store listing, ingredients or product label when available. A pharmacist or clinician can help with treatment or safety questions.', 'कैटलॉग में उपलब्ध होने पर मैं उत्पाद और सामग्री बता सकती हूँ। इलाज या सुरक्षा के लिए फ़ार्मासिस्ट या डॉक्टर से पूछें।', 'Catalogue mein ho toh main product aur ingredients bata sakti hoon. Treatment ya safety ke liye pharmacist ya doctor se poochhiye.'],
  help: ['Ask for a product, price, shade, store hours, or a section to open. Try “lipstick under ₹300” or “open offers.”', 'उत्पाद, कीमत, शेड, स्टोर के समय या किसी सेक्शन के बारे में पूछें। जैसे “₹300 तक लिपस्टिक” या “ऑफ़र खोलो”।', 'Product, price, shade, store hours ya section ke baare mein poochhiye. Jaise “lipstick ₹300 ke andar” ya “offers kholo.”'],
};
export const translation = (locale, en, hi, roman) => locale === 'hi' ? hi : ['roman','mixed'].includes(locale) ? roman : en;
export const words = (key, locale) => translation(locale, ...messages[key]);
export const money = (value, currency, locale = 'en') => new Intl.NumberFormat(locale === 'hi' ? 'hi-IN' : 'en-IN', {
  style: 'currency', currency, minimumFractionDigits: value % 100 ? 2 : 0, maximumFractionDigits: 2,
}).format(value / 100);
export const targetLabels = {
  home: ['the home page', 'होम पेज', 'home page'], categories: ['categories', 'श्रेणियाँ', 'categories'],
  search: ['product search', 'उत्पाद खोज', 'product search'], product: ['product details', 'उत्पाद की जानकारी', 'product details'],
  bag: ['your shopping bag', 'शॉपिंग बैग', 'shopping bag'], offers: ['store offers', 'स्टोर के ऑफ़र', 'store offers'],
  login: ['sign-in', 'लॉगिन', 'login'], register: ['registration', 'रजिस्ट्रेशन', 'registration'],
  profile: ['your profile', 'प्रोफ़ाइल', 'profile'], bills: ['your bills', 'आपके बिल', 'bills'],
  recent: ['recently viewed', 'हाल में देखे उत्पाद', 'recently viewed'], list: ['your shopping list', 'खरीदारी सूची', 'shopping list'],
  favourites: ['your favourites', 'पसंदीदा उत्पाद', 'favourites'], theme: ['the theme setting', 'थीम', 'theme'],
  viewer: ['the 3D viewer', '3D व्यूअर', '3D viewer'], support: ['customer support', 'ग्राहक सहायता', 'customer support'],
};
export function actionText(action, locale) {
  const where = translation(locale, ...targetLabels[action.target]);
  return translation(locale, 'I can open ' + where + '.', 'मैं ' + where + ' खोल सकती हूँ।', 'Main ' + where + ' khol sakti hoon.');
}
export function productText(fact, locale, currency) {
  const name = (locale === 'hi' && fact.nameHi) || fact.name;
  const label = fact.shade ? name + ' (' + fact.shade + ')' : name;
  let result = label + '.';
  if (fact.summary) result += ' ' + fact.summary;
  if (fact.sku) result += ' SKU ' + fact.sku + '.';
  if (fact.size) result += ' ' + fact.size + '.';
  const quote = fact.quote;
  if (quote) {
    const p = value => money(value, currency, locale);
    result += ' ' + translation(locale, (quote.qty / 1000) + ' ' + quote.unit + ' · ' + p(quote.total) + '.',
      (quote.qty / 1000) + ' ' + quote.unit + ' की कीमत ' + p(quote.total) + ' है।',
      (quote.qty / 1000) + ' ' + quote.unit + ' ki keemat ' + p(quote.total) + ' hai.');
    if (quote.mrp) result += ' MRP ' + p(quote.mrp) + '.';
    if (quote.savings) result += ' ' + translation(locale, 'You save ' + p(quote.savings) + '.', 'बचत ' + p(quote.savings) + '।', 'Bachat ' + p(quote.savings) + '.');
    if (quote.offer) result += ' ' + translation(locale, 'Applied offer: ', 'लागू ऑफ़र: ', 'Laga hua offer: ') + quote.offer + '.';
    if (quote.tax) result += ' ' + translation(locale, 'Includes tax of ', 'इसमें कर शामिल है ', 'Tax included hai ') + p(quote.tax) + '.';
  }
  if (typeof fact.inStock === 'boolean') result += ' ' + (fact.inStock
    ? translation(locale, 'In stock.', 'स्टॉक में है।', 'Stock mein hai.')
    : translation(locale, 'This selection is out of stock.', 'यह विकल्प स्टॉक में नहीं है।', 'Yeh selection stock mein nahi hai.'));
  if (fact.shades.length) result += ' ' + translation(locale, 'Listed shades: ', 'दर्ज शेड: ', 'Catalogue shades: ') + fact.shades.map(row => row.name).join(', ') + '.';
  return result;
}
