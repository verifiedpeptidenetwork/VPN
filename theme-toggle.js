/* VPN site-wide light/dark toggle — real color remap, not a page filter.

   What it does in light mode (strict: light backgrounds, dark text only):
   - Dark or saturated backgrounds (solid colors and gradients) become one
     opaque cream tone; faint colored tints/glows are removed entirely.
   - Every text color that isn't already dark becomes one near-black color,
     including gradient-filled headline text. All text/box glows are removed.
   - Neon borders become a dark version of their hue.
   - Hides large, dim, decoratively-positioned background photos/textures
     (absolute/fixed <img> at low opacity, or big url() backgrounds) —
     these exist purely as dark-mode atmosphere and have no clean light-mode
     equivalent, so they're hidden rather than recolored.
   - Never touches normal content images (logos, mascot art, screenshots,
     lightbox thumbnails) — those stay exactly as they are.
   - Everything is reversible: toggling back to dark restores every
     original inline value exactly.

   Include:
   1) in <head>, as early as possible:
      <script>(function(){try{if(localStorage.getItem('vpn_theme')==='light')document.documentElement.setAttribute('data-theme','light');}catch(e){}})();</script>
   2) before </body>:
      <script src="theme-toggle.js" defer></script>
*/
(function(){
  var KEY='vpn_theme';
  var LIGHT_BG_MIN=0.62;          // bg luminance below this (dark or saturated mid-tone) gets the cream fill
  var TEXT_MAX_LUM=0.30;          // text luminance above this is "not dark enough" and becomes TEXT_DARK
  // Professional palette: warm off-white page, white cards, navy text, muted gold accents
  var TEXT_DARK_STR='rgb(15,27,45)'; // navy -- the single text color used everywhere in light mode
  var PAGE_BG='#f3efe6';
  var GOLD='rgb(176,141,60)';
  var HAIRLINE='rgba(15,27,45,0.16)';
  var MIN_ALPHA=0.12;             // ignore near-fully-transparent colors
  var OPAQUE_FLOOR=0.96;          // lightened backgrounds become (at least) this opaque
  var BACKDROP_AREA=180000;       // px^2 — url() backgrounds bigger than this are treated as decorative texture
  var BACKDROP_OPACITY=0.6;       // decorative <img> opacity ceiling to be considered atmosphere, not content

  var touched=[];      // {el,bg,bgImg,color,textShadow} — recolored elements
  var touchedSet=new WeakSet(); // same elements, for O(1) "already recolored" checks
  var hiddenImgs=[];   // {el,prev} — decorative <img> visibility
  var hiddenBgUrls=[]; // {el,bgImg} — decorative url() backgrounds
  var bodyRec=null;

  var SKIP_TAGS={IMG:1,VIDEO:1,SVG:1,CANVAS:1,PICTURE:1,IFRAME:1,SOURCE:1,SCRIPT:1,STYLE:1};
  // Every caller passes a value straight from getComputedStyle(), which the browser
  // already normalizes to rgb()/rgba() -- no need to round-trip it through a probe
  // element + a second getComputedStyle() call just to re-parse it. That extra call,
  // done for every background/text/border check on every element, was the main cost
  // behind the toggle feeling slow on a page this size.
  function toRGBA(colorStr){
    if(!colorStr) return null;
    var m=colorStr.match(/rgba?\(([^)]+)\)/);
    if(!m) return null;
    var p=m[1].split(',').map(function(s){return parseFloat(s);});
    return {r:p[0],g:p[1],b:p[2],a:p.length>3?p[3]:1};
  }
  function luminance(rgb){ return (0.299*rgb.r+0.587*rgb.g+0.114*rgb.b)/255; }

  function rgbToHsl(r,g,b){
    r/=255; g/=255; b/=255;
    var max=Math.max(r,g,b), min=Math.min(r,g,b);
    var h=0,s=0,l=(max+min)/2;
    if(max!==min){
      var d=max-min;
      s = l>0.5 ? d/(2-max-min) : d/(max+min);
      switch(max){
        case r: h=(g-b)/d+(g<b?6:0); break;
        case g: h=(b-r)/d+2; break;
        default: h=(r-g)/d+4;
      }
      h/=6;
    }
    return [h,s,l];
  }

  // One consistent warm cream tone for every lightened background -- not a tint of
  // each panel's own original color. That per-panel-hue approach left some cards
  // reading as pale pink, others pale cyan, etc., which looked inconsistent; this
  // gives every panel across the whole site the same warm, neutral background.
  var LIGHT_BG=[255,253,248]; // card/panel fill
  // "Dark enough to keep" needs low perceived brightness AND a genuinely dark shade --
  // vivid purple/blue/red pass the brightness test alone but still read as neon.
  function isDarkText(rgb){
    return luminance(rgb)<=TEXT_MAX_LUM && rgbToHsl(rgb.r,rgb.g,rgb.b)[2]<=0.36;
  }
  // Dark AND not a strong color (dark gray/black) -- dark maroon/purple/teal still count as "colored"
  // (Very dark colors -- e.g. the navy body color itself -- count as final, so the
  //  re-apply pass doesn't treat navy as "blue" and bump it to royal blue.)
  function isNeutralDark(rgb){
    var hsl=rgbToHsl(rgb.r,rgb.g,rgb.b);
    return isDarkText(rgb) && (hsl[1]<=0.35 || hsl[2]<=0.2);
  }
  function isSaturated(rgb){ return rgbToHsl(rgb.r,rgb.g,rgb.b)[1]>0.25; }
  // Each neon accent maps to a deep "jewel" tone of the same hue family, so headings
  // and accents keep their color identity but read as professional on a light page.
  // Every tone here has at least 4.5:1 contrast on the white card color.
  function jewelFor(rgb){
    var h=rgbToHsl(rgb.r,rgb.g,rgb.b)[0]*360;
    if(h>=330 || h<15)  return 'rgb(138,36,50)';   // red / pink / magenta -> wine
    if(h<40)  return 'rgb(154,74,20)';             // orange -> burnt orange (gold ~44deg stays gold)
    if(h<70)  return 'rgb(135,100,26)';            // yellow / gold -> antique gold
    if(h<165) return 'rgb(45,106,62)';             // green -> forest
    if(h<200) return 'rgb(14,103,115)';            // cyan -> deep teal
    if(h<250) return 'rgb(31,78,140)';             // blue -> royal blue
    if(h<290) return 'rgb(74,58,143)';             // purple -> indigo
    return 'rgb(90,45,130)';                       // violet-magenta -> plum
  }
  // Text color in light mode: neutral (white/gray) text -> navy body color;
  // strongly colored text (headings, labels, accents) -> its jewel tone.
  // Pale tints (lavender/ice-blue "white" body text) count as neutral, not as an accent.
  function lightTextFor(rgb){
    var hsl=rgbToHsl(rgb.r,rgb.g,rgb.b);
    return (hsl[1]>0.35 && hsl[2]<=0.72) ? jewelFor(rgb) : TEXT_DARK_STR;
  }
  function lightenRGB(rgb){
    var a=(rgb.a===undefined?1:rgb.a);
    if(a>MIN_ALPHA) a=Math.max(a,OPAQUE_FLOOR); // opaque, so it fully covers whatever's behind it
    return {r:LIGHT_BG[0],g:LIGHT_BG[1],b:LIGHT_BG[2],a:a};
  }
  function rgbaStr(rgb){
    var a=(rgb.a===undefined?1:rgb.a);
    return a>=1 ? 'rgb('+rgb.r+','+rgb.g+','+rgb.b+')' : 'rgba('+rgb.r+','+rgb.g+','+rgb.b+','+a+')';
  }

  // 'light' = every visible stop is already a light, near-opaque color (keep it);
  // 'panel' = has a solid-ish stop that is dark or saturated (replace with cream);
  // 'glow'  = only faint translucent tints (decorative glow -- just remove it).
  function classifyGradient(str){
    var stops=str.match(/rgba?\([^)]+\)/g) || [];
    var anySolid=false, allLight=true;
    for(var i=0;i<stops.length;i++){
      var p=stops[i].replace(/rgba?\(|\)/g,'').split(',').map(function(s){return parseFloat(s);});
      var rgb={r:p[0],g:p[1],b:p[2],a:p.length>3?p[3]:1};
      if(rgb.a<=MIN_ALPHA) continue;
      if(rgb.a>=0.6) anySolid=true;
      if(rgb.a<0.85 || luminance(rgb)<LIGHT_BG_MIN || isSaturated(rgb)) allLight=false; // bright yellow etc. isn't "light" here
    }
    if(allLight && anySolid) return 'light';
    return anySolid ? 'panel' : 'glow';
  }
  function isTextClip(cs){
    var bc = cs.getPropertyValue('-webkit-background-clip') || cs.backgroundClip || '';
    return bc.indexOf('text')!==-1;
  }

  function shouldSkip(el){
    if(SKIP_TAGS[el.tagName]) return true;
    if(el.id==='vt-toggle-btn') return true;
    // Sidebar nav buttons are styled by the light-mode stylesheet (navy buttons, white text)
    if(el.closest && el.closest('.sb-item')) return true;
    // home.html's sidebar LIGHT/DARK switch is styled by the stylesheet too
    if(el.closest && el.closest('#vpn-theme-toggle')) return true;
    // home.html's tablet-nav yellow file-folder tabs read well in both themes
    if(el.closest && el.closest('.rtab')) return true;
    // Any element that styles itself for both themes opts out with data-vt-skip
    if(el.closest && el.closest('[data-vt-skip]')) return true;
    return false;
  }

  function neutralizeBackdrops(){
    // Already done (re-apply pass) -- recording again would save the light values as "originals"
    if(bodyRec) return;
    // Body: drop any decorative gradient/photo entirely for a clean flat base.
    bodyRec={bg:document.body.style.backgroundColor||'', bgImg:document.body.style.backgroundImage||''};
    document.body.style.setProperty('background-image','none','important');
    document.body.style.setProperty('background-color',PAGE_BG,'important');

    // Read pass first, write pass after -- interleaving getComputedStyle/getBoundingClientRect
    // with style writes forced a full layout per element, which is what made phones stall.
    var hideImgs=[], hideBg=[];
    var imgs=document.querySelectorAll('img');
    for(var i=0;i<imgs.length;i++){
      var cs=getComputedStyle(imgs[i]);
      var op=parseFloat(cs.opacity); if(isNaN(op)) op=1;
      if((cs.position==='absolute'||cs.position==='fixed') && op<BACKDROP_OPACITY) hideImgs.push(imgs[i]);
    }
    var all=document.body.querySelectorAll('*');
    for(var j=0;j<all.length;j++){
      var el=all[j];
      if(el.offsetParent===null) continue; // hidden (inactive views etc.) -- nothing to paint
      if(shouldSkip(el)) continue;
      var bi=getComputedStyle(el).backgroundImage;
      if(bi && bi.indexOf('url(')!==-1){
        var rect=el.getBoundingClientRect();
        if(rect.width*rect.height>BACKDROP_AREA) hideBg.push(el);
      }
    }
    hideImgs.forEach(function(img){ hiddenImgs.push({el:img, prev:img.style.visibility||''}); img.style.setProperty('visibility','hidden','important'); });
    hideBg.forEach(function(el){ hiddenBgUrls.push({el:el, bgImg:el.style.backgroundImage||''}); el.style.setProperty('background-image','none','important'); });
  }

  function restoreBackdrops
(){
    if(bodyRec){
      if(bodyRec.bg) document.body.style.setProperty('background-color',bodyRec.bg); else document.body.style.removeProperty('background-color');
      if(bodyRec.bgImg) document.body.style.setProperty('background-image',bodyRec.bgImg); else document.body.style.removeProperty('background-image');
      bodyRec=null;
    }
    hiddenImgs.forEach(function(r){ if(r.prev) r.el.style.setProperty('visibility',r.prev); else r.el.style.removeProperty('visibility'); });
    hiddenImgs=[];
    hiddenBgUrls.forEach(function(r){ if(r.bgImg) r.el.style.setProperty('background-image',r.bgImg); else r.el.style.removeProperty('background-image'); });
    hiddenBgUrls=[];
  }

  function hexToRGB(str){
    var m=(str||'').trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if(!m) return toRGBA((str||'').trim());
    var h=m[1].length===3 ? m[1].replace(/./g,'$&$&') : m[1];
    return {r:parseInt(h.slice(0,2),16), g:parseInt(h.slice(2,4),16), b:parseInt(h.slice(4,6),16), a:1};
  }
  function tint(rgbStr, amt){ // mix a jewel tone with white
    var c=toRGBA(rgbStr);
    return 'rgb('+Math.round(c.r*amt+255*(1-amt))+','+Math.round(c.g*amt+255*(1-amt))+','+Math.round(c.b*amt+255*(1-amt))+')';
  }
  // Each page banner already defines its own two accent colors (--vh1/--vh2). In light
  // mode the banner becomes a soft wash of those colors' jewel tones with a solid accent
  // bar, and its title takes the deep accent color -- every page stays recognizable.
  function styleHero(el, cs){
    var a1=hexToRGB(cs.getPropertyValue('--vh1')) || {r:176,g:141,b:60};
    var a2=hexToRGB(cs.getPropertyValue('--vh2')) || a1;
    var j1=jewelFor(a1), j2=jewelFor(a2);
    var rec={el:el, bg:el.style.backgroundColor||'', bgImg:el.style.backgroundImage||'', color:el.style.color||'', textShadow:'', filter:'', fill:'', border:{borderBottomColor:el.style.borderBottomColor||''}, extra:{'border-bottom-width':el.style.borderBottomWidth||'','border-bottom-style':el.style.borderBottomStyle||''}};
    el.style.setProperty('background-image','linear-gradient(120deg,'+tint(j1,0.30)+' 0%,'+tint(j1,0.10)+' 45%,'+tint(j2,0.24)+' 100%)','important');
    el.style.setProperty('background-color','rgb(255,253,248)','important');
    el.style.setProperty('border-bottom-color', j1, 'important');
    el.style.setProperty('border-bottom-width','4px','important');
    el.style.setProperty('border-bottom-style','solid','important');
    touched.push(rec); touchedSet.add(el);
    el.setAttribute('data-vt-accent', j1);
    // Titles inside the banner take the deep accent color
    el.querySelectorAll('.vh-title,.ms-hero-title,.vh-eyebrow').forEach(function(t){
      var trec={el:t, bg:t.style.backgroundColor||'', bgImg:t.style.backgroundImage||'', color:t.style.color||'', textShadow:'', filter:'', fill:t.style.getPropertyValue('-webkit-text-fill-color')||''};
      var col = t.classList.contains('vh-eyebrow') ? j2 : j1;
      t.style.setProperty('background-image','none','important');
      t.style.setProperty('color', col, 'important');
      t.style.setProperty('-webkit-text-fill-color', col, 'important');
      touched.push(trec); touchedSet.add(t);
    });
    // Decorative dark layers inside the banner (logo backing disc, scanlines, glyphs)
    el.querySelectorAll('.vh-logo-bg,.vh-logo-ring,.vh-stripe,.vh-scan,.ms-hero-scan,.ms-logo-glow').forEach(function(d){
      var drec={el:d, bg:d.style.backgroundColor||'', bgImg:d.style.backgroundImage||'', color:'', textShadow:'', filter:'', fill:''};
      if(d.classList.contains('vh-logo-bg')){
        d.style.setProperty('background-image','none','important');
        d.style.setProperty('background-color','#ffffff','important');
      } else if(d.classList.contains('vh-logo-ring')){
        d.style.setProperty('background-image','conic-gradient('+j1+','+j2+','+j1+')','important');
      } else {
        d.style.setProperty('background-image','none','important');
        d.style.setProperty('background-color','transparent','important');
      }
      touched.push(drec); touchedSet.add(d);
    });
  }

  // Recolors one element. Shared by the initial full-DOM walk and the
  // MutationObserver (for content added/cloned after the initial pass --
  // e.g. ticker/marquee text that JS duplicates for a seamless loop).
  function processElement(el){
    if(shouldSkip(el)) return;
    if(el.nodeType!==1) return;
    // Recolor each element once per light-mode session; a second pass would record our own
    // light values as the "original" inline styles and break the switch back to dark.
    if(touchedSet.has(el)) return;
    var cs=getComputedStyle(el);
    // small condensed headline font is hard to read on light backgrounds: swap it for a clearer one (CSS below, light mode only)
    if(/Bebas/i.test(cs.fontFamily) && parseFloat(cs.fontSize)<17) el.classList.add('vt-lm-read');
    // Page banners get their own light treatment (tinted with the banner's accent colors)
    if(el.classList && (el.classList.contains('view-hero') || el.classList.contains('ms-hero'))){
      styleHero(el, cs);
      return;
    }
    var bgImgVal=cs.backgroundImage;
    // On a page this size the computed value can come back stale ("none") right after a
    // theme switch; an inline gradient on the element itself is the reliable source.
    if((!bgImgVal || bgImgVal==='none') && el.style.backgroundImage && el.style.backgroundImage.indexOf('gradient(')!==-1){
      bgImgVal=el.style.backgroundImage;
    }
    var isRasterImage = bgImgVal && bgImgVal.indexOf('url(')!==-1;
    var isGradient = bgImgVal && bgImgVal.indexOf('gradient(')!==-1;
    var isTextGradient = isGradient && isTextClip(cs);
    var rec={el:el, bg:el.style.backgroundColor||'', bgImg:el.style.backgroundImage||'', color:el.style.color||'', textShadow:el.style.textShadow||'', filter:el.style.filter||'', fill:el.style.getPropertyValue('-webkit-text-fill-color')||''};
    var ops=[]; function set(p,v,i){ ops.push([p,v,i]); }  // collect writes; applied in a batch after all reads (no layout thrash)
    var changed=false;

    // STRICT LIGHT MODE: light backgrounds + one dark text color. No neon, no tints.
    if(isTextGradient){
      // Gradient-filled headline text -> solid jewel tone of its first strong color (navy if none)
      var stops=(bgImgVal.match(/rgba?\([^)]+\)/g)||[]).map(toRGBA).filter(function(c){return c && c.a>MIN_ALPHA;});
      var lead=stops.filter(function(c){return rgbToHsl(c.r,c.g,c.b)[1]>0.35;})[0];
      var headCol=lead ? jewelFor(lead) : TEXT_DARK_STR;
      set('background-image','none','important');
      set('-webkit-text-fill-color', headCol, 'important');
      set('color', headCol, 'important');
      changed=true;
    } else if(isGradient){
      var g=classifyGradient(bgImgVal);
      if(g!=='light'){
        set('background-image','none','important');
        // a real panel/button gets the cream fill; a faint decorative glow just disappears
        if(g==='panel') set('background-color', rgbaStr({r:LIGHT_BG[0],g:LIGHT_BG[1],b:LIGHT_BG[2],a:1}), 'important');
        changed=true;
      }
    } else if(!isRasterImage){
      var bgRgb=toRGBA(cs.backgroundColor);
      if(bgRgb && bgRgb.a>0 && bgRgb.a<=MIN_ALPHA && isSaturated(bgRgb)){
        // even a very faint colored wash reads as a pink/cyan tint on the off-white page
        set('background-color','transparent','important');
        changed=true;
      } else if(bgRgb && bgRgb.a>MIN_ALPHA){
        if(luminance(bgRgb)<LIGHT_BG_MIN || (bgRgb.a>=0.6 && isSaturated(bgRgb))){
          // dark, mid-tone, or bright colored fill (neon buttons, yellow nav buttons, badges) -> white card
          set('background-color', rgbaStr(lightenRGB(bgRgb)), 'important');
          changed=true;
        } else if(bgRgb.a<0.6 && rgbToHsl(bgRgb.r,bgRgb.g,bgRgb.b)[1]>0.15){
          // translucent colored tint -> reads as pastel pink/cyan on cream; drop it
          set('background-color','transparent','important');
          changed=true;
        }
      }
    }

    if(!isRasterImage){
      var colRgb=toRGBA(cs.color);
      // Anything that isn't already a neutral dark becomes navy or its jewel tone
      if(colRgb && colRgb.a>MIN_ALPHA && !isNeutralDark(colRgb)){
        set('color', lightTextFor(colRgb), 'important');
        changed=true;
      }
      var fill=cs.getPropertyValue('-webkit-text-fill-color');
      var fillRgb=toRGBA(fill);
      if(fillRgb && fillRgb.a>MIN_ALPHA && !isNeutralDark(fillRgb)){
        set('-webkit-text-fill-color', lightTextFor(fillRgb), 'important');
        changed=true;
      }
    }

    // Neon drop-shadow glows (filter) -> off. Images are skipped above, so logo art keeps its look.
    if(cs.filter && cs.filter.indexOf('drop-shadow')!==-1){
      set('filter','none','important');
      changed=true;
    }

    // Borders: thick accent borders -> jewel tone; every other colored/light border -> thin navy hairline
    var BORDER_SIDES=['borderTopColor','borderRightColor','borderBottomColor','borderLeftColor'];
    var BORDER_WIDTH={borderTopColor:'borderTopWidth',borderRightColor:'borderRightWidth',borderBottomColor:'borderBottomWidth',borderLeftColor:'borderLeftWidth'};
    var BORDER_CSS_PROP={borderTopColor:'border-top-color',borderRightColor:'border-right-color',borderBottomColor:'border-bottom-color',borderLeftColor:'border-left-color'};
    for(var s=0;s<BORDER_SIDES.length;s++){
      var side=BORDER_SIDES[s];
      var borderRgb=toRGBA(cs[side]);
      if(borderRgb && borderRgb.a>MIN_ALPHA && parseFloat(cs[BORDER_WIDTH[side]])>0 && !isNeutralDark(borderRgb)){
        if(!rec.border) rec.border={};
        rec.border[side]=el.style[side]||'';
        // thick accent bars keep their color family as a jewel tone (gold if neutral); thin lines -> hairline
        var thick=parseFloat(cs[BORDER_WIDTH[side]])>=2;
        set(BORDER_CSS_PROP[side], thick ? (isSaturated(borderRgb) ? jewelFor(borderRgb) : GOLD) : HAIRLINE, 'important');
        changed=true;
      }
    }
    if(changed){ touchedSet.add(el); return {rec:rec,ops:ops}; }
    return null;
  }

  // Recolouring every element of this very large page in one go froze phones for seconds.
  // Now: what's on screen (page shell + the open view) is done first in ~10 ms slices so the
  // tap stays responsive; hidden views follow in the background, and a view opened before
  // its turn is done right away.
  var lightJob=0;
  function applyPlan(p){ if(!p) return; var st=p.rec.el.style; for(var i=0;i<p.ops.length;i++) st.setProperty(p.ops[i][0],p.ops[i][1],p.ops[i][2]); touched.push(p.rec); }
  function runSlices(list, job, done){
    var i=0;
    (function step(){
      if(job!==lightJob) return;
      var t0=performance.now();
      var plans=[];
      while(i<list.length && performance.now()-t0<8){ var p=processElement(list[i++]); if(p) plans.push(p); }
      for(var q=0;q<plans.length;q++) applyPlan(plans[q]);
      if(i<list.length) setTimeout(step, 0); else if(done) done();
    })();
  }
  var idle = window.requestIdleCallback ? function(cb){ return window.requestIdleCallback(cb,{timeout:600}); } : function(cb){ return setTimeout(cb,60); };
  function processView(v, job){
    if(!v || v.__vtDone===job) return; v.__vtDone=job;
    runSlices([v].concat(Array.prototype.slice.call(v.querySelectorAll('*'))), job);
  }
  function applyLight(){
    var job=++lightJob;
    neutralizeBackdrops();
    startObserver();
    var all=document.body.querySelectorAll('*'), first=[], views=[];
    for(var i=0;i<all.length;i++){
      var el=all[i];
      if(el.classList && el.classList.contains('view')){ views.push(el); continue; }
      var v=el.closest ? el.closest('.view') : null;
      if(v && !v.classList.contains('active')) continue; // done per view later
      first.push(el);
    }
    views.forEach(function(v){ if(v.classList.contains('active')){ first.push(v); v.__vtDone=job; } });
    runSlices(first, job, function(){
      (function next(k){
        if(job!==lightJob || k>=views.length) return;
        idle(function(){ processView(views[k], job); next(k+1); });
      })(0);
    });
  }
  // Opening a view that hasn't been recoloured yet: do it now
  document.addEventListener('click', function(){
    if(current()!=='light') return;
    setTimeout(function(){ var v=document.querySelector('.view.active'); if(v) processView(v, lightJob); }, 30);
  }, true);

  var observer=null;
  function startObserver(){
    if(observer) return;
    observer=new MutationObserver(function(mutations){
      for(var i=0;i<mutations.length;i++){
        var added=mutations[i].addedNodes;
        for(var j=0;j<added.length;j++){
          var node=added[j];
          if(node.nodeType!==1) continue;
          var plans=[processElement(node)];
          var descendants=node.querySelectorAll ? node.querySelectorAll('*') : [];
          for(var k=0;k<descendants.length;k++) plans.push(processElement(descendants[k]));
          for(var q=0;q<plans.length;q++) applyPlan(plans[q]);
        }
      }
    });
    observer.observe(document.body, {childList:true, subtree:true});
  }
  function stopObserver(){
    if(observer){ observer.disconnect(); observer=null; }
  }

  function revertLight(){
    lightJob++;
    stopObserver();
    for(var i=0;i<touched.length;i++){
      var rec=touched[i];
      if(rec.bg) rec.el.style.setProperty('background-color', rec.bg); else rec.el.style.removeProperty('background-color');
      if(rec.bgImg) rec.el.style.setProperty('background-image', rec.bgImg); else rec.el.style.removeProperty('background-image');
      if(rec.color) rec.el.style.setProperty('color', rec.color); else rec.el.style.removeProperty('color');
      if(rec.textShadow) rec.el.style.setProperty('text-shadow', rec.textShadow); else rec.el.style.removeProperty('text-shadow');
      if(rec.filter) rec.el.style.setProperty('filter', rec.filter); else rec.el.style.removeProperty('filter');
      if(rec.fill) rec.el.style.setProperty('-webkit-text-fill-color', rec.fill); else rec.el.style.removeProperty('-webkit-text-fill-color');
      if(rec.extra){
        for(var prop in rec.extra){
          if(rec.extra[prop]) rec.el.style.setProperty(prop, rec.extra[prop]); else rec.el.style.removeProperty(prop);
        }
      }
      if(rec.border){
        for(var side in rec.border){
          if(rec.border[side]) rec.el.style[side]=rec.border[side]; else rec.el.style.removeProperty(side.replace(/([A-Z])/g,'-$1').toLowerCase());
        }
      }
    }
    touched=[];
    touchedSet=new WeakSet();
    restoreBackdrops();
  }

  function current(){ return document.documentElement.getAttribute('data-theme')||'dark'; }
  function apply(theme, isInit){
    if(theme==='light'){
      document.documentElement.setAttribute('data-theme','light');
      if(isInit) applyLight(); else setTimeout(applyLight, 16);
    } else {
      document.documentElement.removeAttribute('data-theme');
      if(!isInit) revertLight();
    }
    try{localStorage.setItem(KEY,theme);}catch(e){}
    var btn=document.getElementById('vt-toggle-btn');
    if(btn){
      btn.textContent = theme==='light' ? '🌙' : '☀️';
      btn.setAttribute('aria-pressed', theme==='light' ? 'true' : 'false');
    }
    try{ document.dispatchEvent(new CustomEvent('vpn-theme-change',{detail:theme})); }catch(e){}
  }
  // Shared entry point so other buttons (e.g. home.html's sidebar toggle) use this same light mode
  window.vpnThemeToggle=function(){ apply(current()==='light' ? 'dark' : 'light'); };

  function injectStyle(){
    if(document.getElementById('vt-toggle-style')) return;
    var css=
      /* Docked top-right, below the ticker + nav bar (~92px tall on mobile) so it
         never sits under scrolling ticker text, and clear of the bottom-corner
         clutter (mascot, music player, back-to-top). */
      '#vt-toggle-btn{position:fixed;top:6rem;right:0.6rem;z-index:2147483647;width:38px;height:38px;border-radius:50%;border:1.5px solid rgba(0,245,255,0.6);background:rgba(10,0,26,0.88);color:rgba(0,245,255,0.9);font-size:1.15rem;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:0 0 10px rgba(0,245,255,0.3);transition:transform 0.15s,box-shadow 0.15s,opacity 0.15s;padding:0;font-family:inherit;opacity:0.9;}'
      +'#vt-toggle-btn:hover{opacity:1;transform:scale(1.12);box-shadow:0 0 18px rgba(0,245,255,0.6),0 0 34px rgba(0,245,255,0.25);border-color:#00f5ff;color:#00f5ff;}'
      +'#vt-toggle-btn:active{transform:scale(0.94);}'
      +'@media print{#vt-toggle-btn{display:none!important;}}'
      /* Text size controls: stacked under the moon button. Sized in px so they
         don't grow with the text they control. */
      +'#vt-text-ctrl{position:fixed;top:calc(6rem + 46px);right:0.6rem;z-index:2147483647;display:flex;flex-direction:column;gap:6px;align-items:center;}'
      +'#vt-text-ctrl button{width:38px;height:32px;border-radius:9px;border:1.5px solid rgba(0,245,255,0.6);background:rgba(10,0,26,0.88);color:#7ff7ff;font:700 14px/1 Rajdhani,Arial,sans-serif;letter-spacing:0;cursor:pointer;padding:0;display:flex;align-items:center;justify-content:center;box-shadow:0 0 8px rgba(0,245,255,0.25);transition:transform 0.15s,background 0.15s;}'
      +'#vt-text-ctrl button:hover:not(:disabled){transform:scale(1.08);background:rgba(0,245,255,0.18);}'
      +'#vt-text-ctrl button:disabled{opacity:0.35;cursor:default;}'
      +'#vt-text-toast{position:absolute;right:46px;top:16px;white-space:nowrap;font:700 13px/1 Rajdhani,Arial,sans-serif;letter-spacing:0.08em;padding:6px 10px;border-radius:6px;background:rgba(10,0,26,0.92);color:#7ff7ff;border:1px solid rgba(0,245,255,0.5);opacity:0;pointer-events:none;transition:opacity 0.2s;}'
      +'#vt-text-toast.show{opacity:1;}'
      +'html[data-theme="light"] #vt-text-ctrl button{background:#13294b;color:#f3d27a;border:2px solid #b08d3c;}'
      +'html[data-theme="light"] #vt-text-ctrl button:hover:not(:disabled){background:#1d3a66;}'
      +'html[data-theme="light"] #vt-text-toast{background:#13294b;color:#f3d27a;border-color:#b08d3c;}'
      +'@media print{#vt-text-ctrl{display:none!important;}}'
      /* Quick dock (portrait only): one ⚙ button + labeled menu replaces the corner clutter */
      +'#vt-dock{display:none;}'
      +'@media (orientation:portrait) and (max-width:1100px){'
      +  '#vt-toggle-btn,#vt-text-ctrl,#vpn-mp-fab,#vpn-back-top{display:none!important;}'
      +  '#vt-dock{display:flex;flex-direction:column;align-items:flex-end;gap:10px;position:fixed;right:14px;bottom:calc(18px + env(safe-area-inset-bottom,0px));z-index:2147483646;font:700 15px/1 Rajdhani,Arial,sans-serif;}'
      +  '#gw-fab-home{width:58px!important;height:58px!important;}'
      +'}'
      /* above home.html's phone bottom nav bar */
      +'@media (orientation:portrait) and (max-width:900px){body:has(#vpn-bottom-nav) #vt-dock{bottom:calc(64px + 14px + env(safe-area-inset-bottom,0px));}}'
      +'#vt-dock-btn{width:52px;height:52px;border-radius:50%;border:2px solid rgba(0,245,255,0.7);background:rgba(8,0,24,0.94);color:#7ff7ff;font-size:24px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:0 0 14px rgba(0,245,255,0.35);padding:0;}'
      +'#vt-dock-panel{display:none;flex-direction:column;gap:8px;padding:12px;min-width:200px;border-radius:14px;background:rgba(8,0,24,0.96);border:1.5px solid rgba(0,245,255,0.5);box-shadow:0 8px 30px rgba(0,0,0,0.6);}'
      +'#vt-dock.open #vt-dock-panel{display:flex;}'
      +'.vt-dock-item{display:flex;align-items:center;gap:8px;width:100%;padding:11px 14px;border-radius:9px;border:1px solid rgba(0,245,255,0.3);background:rgba(0,245,255,0.06);color:#d8f4ff;font:700 15px/1 Rajdhani,Arial,sans-serif;letter-spacing:0.04em;cursor:pointer;text-align:left;}'
      +'.vt-dock-row{display:flex;align-items:center;gap:8px;padding:6px 6px 6px 14px;border-radius:9px;border:1px solid rgba(0,245,255,0.3);background:rgba(0,245,255,0.06);color:#d8f4ff;}'
      +'.vt-dock-lbl{flex:1;letter-spacing:0.08em;font-size:13px;opacity:0.8;}'
      +'#vt-dock-pct{min-width:44px;text-align:center;font-size:14px;}'
      +'.vt-dock-sm{width:40px;height:36px;border-radius:8px;border:1px solid rgba(0,245,255,0.5);background:rgba(0,245,255,0.1);color:#7ff7ff;font:700 15px/1 Rajdhani,Arial,sans-serif;cursor:pointer;padding:0;}'
      +'.vt-dock-sm:disabled{opacity:0.35;cursor:default;}'
      +'html[data-theme="light"] #vt-dock-btn{background:#13294b;color:#f3d27a;border-color:#b08d3c;}'
      +'html[data-theme="light"] #vt-dock-panel{background:#fffdf8;border-color:#b08d3c;}'
      +'html[data-theme="light"] .vt-dock-item,html[data-theme="light"] .vt-dock-row{background:#13294b;border-color:#13294b;color:#fffdf8;-webkit-text-stroke:0;}'
      +'html[data-theme="light"] .vt-dock-sm{background:rgba(243,210,122,0.15);border-color:#b08d3c;color:#f3d27a;-webkit-text-stroke:0;}'
      +'html[data-theme="light"] #vt-dock *{-webkit-text-stroke:0!important;}'
      +'#vt-top-btn{position:fixed;right:1.4rem;bottom:calc(1.4rem + env(safe-area-inset-bottom,0px));z-index:2147483646;width:50px;height:50px;border-radius:50%;border:2px solid #00f5ff;background:rgba(0,8,28,0.96);color:#00f5ff;font:700 24px/1 Rajdhani,Arial,sans-serif;cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:0 0 18px rgba(0,245,255,0.5);}'
      +'#vt-top-btn:active{transform:scale(0.92);}'
      +'body:has(#vpn-back-top) #vt-top-btn{display:none;}'
      +'html[data-theme="light"] #vt-top-btn{background:#13294b;color:#f3d27a;border-color:#b08d3c;box-shadow:0 4px 14px rgba(19,41,75,0.35);}'
      +'@media print{#vt-top-btn{display:none!important;}}'
      +'@media (orientation:portrait) and (max-width:1100px){body #vt-top-btn{display:flex!important;right:78px;bottom:calc(19px + env(safe-area-inset-bottom,0px));}}'
      +'@media (orientation:portrait) and (max-width:900px){body:has(#vpn-bottom-nav) #vt-top-btn{bottom:calc(64px + 15px + env(safe-area-inset-bottom,0px));}}'
      +'body:has(#dg:not(.hidden)) #vt-top-btn{display:none!important;}'
      +'@media print{#vt-dock{display:none!important;}}'
      /* Desktop + landscape too: the theme and A+/A− buttons live inside the ⚙ menu (home.html keeps its own #vpn-gear) */
      +'@media (orientation:landscape),(min-width:1101px){'
      +  'body:not(:has(#vpn-gear)) :is(#vt-toggle-btn,#vt-text-ctrl,#vpn-mp-fab,#vpn-back-top){display:none!important;}'
      +  'body:not(:has(#vpn-gear)) #vt-dock{display:flex;flex-direction:column;align-items:flex-end;gap:10px;position:fixed;right:16px;bottom:calc(18px + env(safe-area-inset-bottom,0px));z-index:2147483646;font:700 15px/1 Rajdhani,Arial,sans-serif;}'
      +  'body:not(:has(#vpn-gear)) #vt-dock-btn{width:48px;height:48px;font-size:22px;}'
      +  'body:not(:has(#vpn-gear)) #vt-top-btn{right:76px;bottom:calc(18px + env(safe-area-inset-bottom,0px));width:48px;height:48px;}'
      +'}'
      /* light mode readability: clearer font for small condensed text + darker accents that pass contrast */
      +'html[data-theme="light"] .vt-lm-read{font-family:Rajdhani,"Segoe UI",Roboto,Arial,sans-serif!important;font-weight:700!important;letter-spacing:0.03em!important;}'
      +'html[data-theme="light"] .hf-t,html[data-theme="light"] .hf-btn:not(.hf-pri){color:#0b5f9e!important;}'
      +'html[data-theme="light"] .hf-btn.hf-pri{background:#0b5f9e!important;color:#fff!important;}'
      +'html[data-theme="light"] #vpn-sidebar .sb-item.sb-active{background:#7a5c14!important;color:#fffdf8!important;}'
      /* portrait phones: one tidy stack at the right edge — ⚙ at the bottom, ↑ above it, both 42px; ↑ only once scrolled */
      +'@media (orientation:portrait) and (max-width:900px){'
      +  '#vt-dock{right:10px!important;}'
      +  '#vt-dock-btn{width:42px!important;height:42px!important;font-size:20px!important;background:rgba(8,0,24,0.82)!important;box-shadow:0 2px 10px rgba(0,0,0,0.45)!important;}'
      +  'body #vt-top-btn{right:10px!important;width:42px!important;height:42px!important;font-size:20px!important;background:rgba(0,8,28,0.82)!important;box-shadow:0 2px 10px rgba(0,0,0,0.45)!important;bottom:calc(18px + 42px + 8px + env(safe-area-inset-bottom,0px))!important;opacity:0;pointer-events:none;transform:translateY(8px);transition:opacity .2s,transform .2s;}'
      +  'body:has(#vpn-bottom-nav) #vt-top-btn{bottom:calc(64px + 14px + 42px + 8px + env(safe-area-inset-bottom,0px))!important;}'
      +  'body #vt-top-btn.vt-top-on{opacity:1;pointer-events:auto;transform:none;}'
      /* home.html has its own fuller ⚙ menu (#vpn-gear): hide the duplicate dock there and stack ↑ above that gear */
      /* pages' own older back-to-top buttons sat on top of the ⚙ button; the shared ↑ (#vt-top-btn) replaces them */
      +'#ln-top-btn,#vpn-back-to-top{display:none!important;}'
      +  'body:has(#vpn-gear) #vt-dock{display:none!important;}'
      +  'body:has(#vpn-gear) #vt-top-btn{bottom:calc(76px + 42px + 8px + env(safe-area-inset-bottom,0px))!important;}'
      +'}'
      /* Phones: keep home.html's search bar clear of the corner controls (landscape still shows them) */
      +'@media(max-width:900px) and (orientation:landscape){#vpnSearchBar{padding-right:56px!important;box-sizing:border-box;}}'
      /* Light mode, stylesheet half: these can't be handled per-element from JS
         (pseudo-elements, every glow) and vanish automatically when data-theme is removed. */
      +'html[data-theme="light"] body *:not(img):not(video):not(canvas){text-shadow:none!important;box-shadow:none!important;}'
      +'html[data-theme="light"] body *::before,html[data-theme="light"] body *::after{text-shadow:none!important;box-shadow:none!important;}'
      +'html[data-theme="light"] body::before,html[data-theme="light"] body::after{display:none!important;}'
      /* Neon glow filters on logo/mascot art read as pink smudges on a light page */
      +'html[data-theme="light"] img{filter:none!important;}'
      /* Bolder text: the thin display fonts relied on neon glow for weight in dark mode.
         A hairline stroke in the text's own color thickens every font evenly. */
      +'html[data-theme="light"] body{-webkit-font-smoothing:antialiased;}'
      +'html[data-theme="light"] body *:not(svg):not(svg *){-webkit-text-stroke:0.35px currentColor;}'
      +'html[data-theme="light"] input,html[data-theme="light"] textarea,html[data-theme="light"] select{-webkit-text-stroke:0!important;font-weight:600;}'
      +'html[data-theme="light"] #starfield,html[data-theme="light"] #scene-canvas,html[data-theme="light"] #petals-canvas,html[data-theme="light"] .scan-line,html[data-theme="light"] .bg-glow,'
      +'html[data-theme="light"] #vpn-logo-petals,html[data-theme="light"] #vpn-logo-matrix,html[data-theme="light"] #vpn-matrix-canvas,html[data-theme="light"] #vpn-petals-canvas{display:none!important;}'
      /* Decorative pseudo-element layers (neon gradient lines, glows, dark overlays) have no
         light-mode equivalent -- strip their fills. Text content in pseudo-elements is unaffected. */
      +'html[data-theme="light"] body *::before,html[data-theme="light"] body *::after{background-image:none!important;background-color:transparent!important;}'
      /* ...except the file-folder tab on home.html's tablet nav buttons */
      /* Hover in light mode: a darker navy + gold glow, and a pale-gold highlight so the dark text stays easy to read
         (beats inline onmouseover dark backgrounds, which are not !important). Navy buttons keep their own hover. */
      +'html[data-theme="light"] body :is(a,button,summary,[onclick],[role="button"],.qnav-card,.hbtn,.vpn-rule,.study-card,.qg-filter,.home-group-h,label):not(.sb-item):not(.rtab):not(.home-cta-primary):not(#vpn-theme-toggle):not(#vt-toggle-btn):not(.vt-dock-item):not(.vt-dock-row):not(.vt-dock-sm):not(#vt-dock-btn):not(#vt-text-ctrl button):not(#vpn-back-top):not(#cs-close-all-btn):hover{'
      +'box-shadow:0 0 0 2px rgba(19,41,75,0.55),0 6px 16px -4px rgba(19,41,75,0.45),0 0 20px 2px rgba(176,141,60,0.55)!important;background-color:#fff4d6!important;color:#0f1b2d!important;-webkit-text-fill-color:currentColor;transition:box-shadow .15s,background-color .15s;}'
      +'html[data-theme="light"] body :is(a,button,summary,[onclick],.qnav-card,.hbtn,.vpn-rule,.study-card):not(.sb-item):not(.rtab):not(.home-cta-primary):hover *:not(img):not(svg):not(svg *){color:#0f1b2d!important;-webkit-text-fill-color:#0f1b2d;}'
      +'html[data-theme="light"] .home-cta-primary:hover,html[data-theme="light"] .sb-item:hover{box-shadow:0 0 0 2px #b08d3c,0 0 18px 2px rgba(176,141,60,0.6)!important;}'
      +'html[data-theme="light"] .rtab::before{background-color:#ffe066!important;}'
      +'html[data-theme="light"] .rtab.rtab-active::before{background-color:#fffbe6!important;}'
      +'html[data-theme="light"] ::placeholder{color:#6b6460!important;opacity:1!important;-webkit-text-fill-color:#6b6460!important;}'
      /* Corner moon button in light mode: navy disc with a gold ring, fully visible */
      +'html[data-theme="light"] #vt-toggle-btn{background:#13294b;color:#f3d27a;border:2px solid #b08d3c;opacity:1;}'
      +'html[data-theme="light"] #vt-toggle-btn:hover{background:#1d3a66;border-color:#d4ad55;transform:scale(1.1);}'
      /* home.html sidebar LIGHT/DARK switch: navy bar, white label, gold track + thumb */
      +'html[data-theme="light"] #vpn-theme-toggle{background:#13294b!important;color:#fffdf8!important;border-top:1px solid #b08d3c!important;-webkit-text-stroke:0!important;}'
      +'html[data-theme="light"] #vpn-theme-toggle *{color:#fffdf8!important;-webkit-text-fill-color:#fffdf8!important;-webkit-text-stroke:0!important;}'
      +'html[data-theme="light"] #vpn-theme-toggle:hover{background:#1d3a66!important;}'
      +'html[data-theme="light"] #vpn-theme-toggle .tgl-track{background:rgba(176,141,60,0.35)!important;border:1px solid #b08d3c!important;}'
      +'html[data-theme="light"] #vpn-theme-toggle .tgl-thumb{background:#f3d27a!important;}'
      /* Sidebar nav: navy buttons with white text and a gold edge; active/hover get a gold fill bar */
      +'html[data-theme="light"] #vpn-sidebar{border-right:1px solid rgba(15,27,45,0.12)!important;}'
      +'html[data-theme="light"] .sb-item{background:#13294b!important;background-image:none!important;color:#fffdf8!important;-webkit-text-fill-color:#fffdf8!important;border:1px solid #13294b!important;border-left:4px solid #b08d3c!important;-webkit-text-stroke:0!important;}'
      +'html[data-theme="light"] .sb-item *{color:#fffdf8!important;-webkit-text-fill-color:#fffdf8!important;-webkit-text-stroke:0!important;}'
      +'html[data-theme="light"] .sb-item:hover{background:#1d3a66!important;}'
      +'html[data-theme="light"] .sb-item.sb-active{background:#b08d3c!important;border-color:#b08d3c!important;color:#0f1b2d!important;-webkit-text-fill-color:#0f1b2d!important;}'
      +'html[data-theme="light"] .sb-item.sb-active *{color:#0f1b2d!important;-webkit-text-fill-color:#0f1b2d!important;}';
    var s=document.createElement('style');
    s.id='vt-toggle-style'; s.textContent=css;
    document.head.appendChild(s);
  }
  function injectButton(){
    if(document.getElementById('vt-toggle-btn')) return;
    var btn=document.createElement('button');
    btn.id='vt-toggle-btn'; btn.type='button';
    btn.title='Toggle light / dark mode';
    btn.setAttribute('aria-label','Toggle light and dark mode');
    btn.setAttribute('aria-pressed', current()==='light' ? 'true' : 'false');
    btn.textContent = current()==='light' ? '🌙' : '☀️';
    btn.addEventListener('click', function(){ apply(current()==='light' ? 'dark' : 'light'); });
    document.body.appendChild(btn);
  }

  // Re-walk the DOM and fix anything the first pass missed. On a very large page,
  // a handful of elements can occasionally read a stale computed style back when
  // thousands of getComputedStyle/style-mutation calls fire in one tight synchronous
  // loop; re-running shortly after (and again once the page is fully settled) is cheap
  // and catches those without needing to chase the exact cause on every huge page.
  function reapplyIfLight(){
    if(current()==='light') applyLight();
  }

  // ── TEXT SIZE (A− / A+) ─────────────────────────────────────────
  // Nearly all text on the site is sized in rem, so scaling the root font size
  // scales every word without zooming images or breaking the layout. Inline
  // !important on <html>/<body> beats home.html's "font-size:16px !important".
  var TEXT_KEY='vpn_text_scale';
  var TEXT_STEPS=[0.9,1,1.1,1.25,1.4,1.6];
  var baseHtmlPx=null, baseBodyPx=null, toastTimer=null;
  function savedTextStep(){
    var v=1; try{ v=parseFloat(localStorage.getItem(TEXT_KEY))||1; }catch(e){}
    var i=TEXT_STEPS.indexOf(v); return i===-1 ? 1 : i;
  }
  function applyTextScale(step, announce){
    var scale=TEXT_STEPS[step];
    var root=document.documentElement, body=document.body;
    if(baseHtmlPx===null){
      baseHtmlPx=parseFloat(getComputedStyle(root).fontSize)||16;
      baseBodyPx=parseFloat(getComputedStyle(body).fontSize)||baseHtmlPx;
    }
    if(scale===1){
      root.style.removeProperty('font-size'); body.style.removeProperty('font-size');
    } else {
      root.style.setProperty('font-size',(baseHtmlPx*scale)+'px','important');
      body.style.setProperty('font-size',(baseBodyPx*scale)+'px','important');
    }
    try{ localStorage.setItem(TEXT_KEY, String(scale)); }catch(e){}
    ['vt-text-minus','vt-dock-minus'].forEach(function(id){ var b=document.getElementById(id); if(b) b.disabled = step===0; });
    ['vt-text-plus','vt-dock-plus'].forEach(function(id){ var b=document.getElementById(id); if(b) b.disabled = step===TEXT_STEPS.length-1; });
    var pct=document.getElementById('vt-dock-pct'); if(pct) pct.textContent=Math.round(scale*100)+'%';
    if(announce){
      var t=document.getElementById('vt-text-toast');
      if(t){
        t.textContent='TEXT '+Math.round(scale*100)+'%';
        t.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer=setTimeout(function(){ t.classList.remove('show'); },1200);
      }
    }
  }
  function injectTextControls(){
    if(document.getElementById('vt-text-ctrl')) return;
    var wrap=document.createElement('div');
    wrap.id='vt-text-ctrl'; wrap.setAttribute('data-vt-skip','');
    wrap.innerHTML=
      '<button type="button" id="vt-text-plus" title="Bigger text" aria-label="Increase text size">A+</button>'+
      '<button type="button" id="vt-text-minus" title="Smaller text" aria-label="Decrease text size">A−</button>'+
      '<div id="vt-text-toast" role="status" aria-live="polite"></div>';
    document.body.appendChild(wrap);
    textStep=savedTextStep();
    document.getElementById('vt-text-plus').addEventListener('click',function(){ textBigger(true); });
    document.getElementById('vt-text-minus').addEventListener('click',function(){ textSmaller(true); });
    applyTextScale(textStep,false);
  }
  var textStep=1;
  function textBigger(announce){ if(textStep<TEXT_STEPS.length-1){ textStep++; applyTextScale(textStep,announce); } }
  function textSmaller(announce){ if(textStep>0){ textStep--; applyTextScale(textStep,announce); } }

  // ── PORTRAIT QUICK DOCK ─────────────────────────────────────────
  // On portrait phones/tablets the separate corner buttons (light/dark, A+/A-,
  // music, back-to-top) become one ⚙ button that opens a labeled menu. Desktop
  // and landscape keep the individual buttons. The page's own music player and
  // back-to-top button are reused when present, so this works on every page.
  function injectDock(){
    if(document.getElementById('vt-dock')) return;
    var dock=document.createElement('div');
    dock.id='vt-dock'; dock.setAttribute('data-vt-skip','');
    var hasMusic = !!(window.vpnMPExpand && document.getElementById('vpn-mp-fab'));
    dock.innerHTML=
      '<div id="vt-dock-panel" role="menu" aria-label="Quick settings">'+
        '<button type="button" class="vt-dock-item" id="vt-dock-theme"></button>'+
        '<div class="vt-dock-row"><span class="vt-dock-lbl">TEXT</span>'+
          '<button type="button" class="vt-dock-sm" id="vt-dock-minus" aria-label="Smaller text">A−</button>'+
          '<span id="vt-dock-pct">100%</span>'+
          '<button type="button" class="vt-dock-sm" id="vt-dock-plus" aria-label="Bigger text">A+</button></div>'+
        (hasMusic ? '<button type="button" class="vt-dock-item" id="vt-dock-music">🎵 Music player</button>' : '')+
        '<button type="button" class="vt-dock-item" id="vt-dock-top">↑ Back to top</button>'+
      '</div>'+
      '<button type="button" id="vt-dock-btn" aria-label="Quick settings" aria-expanded="false">⚙</button>';
    document.body.appendChild(dock);
    var btn=document.getElementById('vt-dock-btn');
    function setOpen(open){ dock.classList.toggle('open',open); btn.setAttribute('aria-expanded',open?'true':'false'); btn.textContent=open?'✕':'⚙'; }
    function syncTheme(){ document.getElementById('vt-dock-theme').textContent = current()==='light' ? '🌙 Dark mode' : '☀️ Light mode'; }
    btn.addEventListener('click',function(e){ e.stopPropagation(); setOpen(!dock.classList.contains('open')); });
    document.getElementById('vt-dock-theme').addEventListener('click',function(){ apply(current()==='light' ? 'dark' : 'light'); });
    document.getElementById('vt-dock-plus').addEventListener('click',function(){ textBigger(false); });
    document.getElementById('vt-dock-minus').addEventListener('click',function(){ textSmaller(false); });
    if(hasMusic) document.getElementById('vt-dock-music').addEventListener('click',function(){ setOpen(false); window.vpnMPExpand(); });
    document.getElementById('vt-dock-top').addEventListener('click',function(){ setOpen(false); scrollAllTop(); });
    document.addEventListener('click',function(e){ if(!dock.contains(e.target)) setOpen(false); });
    document.addEventListener('vpn-theme-change', syncTheme);
    syncTheme();
    applyTextScale(textStep,false); // fill in the % readout + disabled states
  }

  // Back to top: some pages scroll the window, home.html scrolls <body>, and a few
  // scroll an inner panel — reset every one that is scrolled.
  function scrollAllTop(){
    try{ window.scrollTo({top:0,behavior:'smooth'}); }catch(e){ window.scrollTo(0,0); }
    var els=[document.scrollingElement, document.documentElement, document.body];
    document.querySelectorAll('main,[class*="content"],[id*="content"],.view.active,.page-wrap').forEach(function(el){ els.push(el); });
    els = els.filter(function(el){ return el && el.scrollTop>0; });
    els.forEach(function(el){ try{ el.scrollTo({top:0,behavior:'smooth'}); }catch(e){} });
    // smooth scrolling is ignored on some scroll containers — make sure we land at the top
    setTimeout(function(){ els.forEach(function(el){ if(el.scrollTop>0) el.scrollTop=0; }); if(window.pageYOffset>0) window.scrollTo(0,0); }, 450);
  }
  window.vpnScrollTop = scrollAllTop;

  // A visible ↑ button on every page: desktop uses the page's own #vpn-back-top when it
  // has one; portrait phones/tablets always get this one, next to the ⚙ dock.
  function injectTopButton(){
    var own=document.getElementById('vpn-back-top');
    if(own) own.onclick=function(e){ e.preventDefault(); scrollAllTop(); };
    if(document.getElementById('vt-top-btn')) return;
    var b=document.createElement('button');
    b.type='button'; b.id='vt-top-btn'; b.setAttribute('data-vt-skip',''); b.setAttribute('aria-label','Back to top'); b.title='Back to top';
    b.textContent='↑';
    b.addEventListener('click',scrollAllTop);
    document.body.appendChild(b);
    // only show ↑ once the reader has scrolled (pages scroll either the window or <body>)
    function syncTop(){
      var y=Math.max(window.scrollY||0, document.documentElement.scrollTop||0, document.body.scrollTop||0);
      b.classList.toggle('vt-top-on', y>500);
    }
    window.addEventListener('scroll',syncTop,{passive:true});
    document.addEventListener('scroll',syncTop,{passive:true,capture:true});
    syncTop();
  }

  function init(){
    injectStyle();
    injectButton();
    injectTextControls();
    injectDock();
    injectTopButton();
    if(current()==='light') applyLight();
    setTimeout(reapplyIfLight, 400);
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

/* Light-mode contrast guard: after the light theme is applied, any text that is still hard to read
   (dark text left on a dark box, or light text on a light box) gets fixed:
   grey/black boxes become light cards, coloured boxes keep their colour and get white text.
   Everything it changes is recorded and restored when switching back to dark mode. */
(function(){
  var changed = [], busy = false, timer = null;
  function parse(c){ var m = (c || '').match(/[\d.]+/g); if (!m) return null; return { r:+m[0], g:+m[1], b:+m[2], a: m[3] == null ? 1 : +m[3] }; }
  function lum(o){ var a = [o.r, o.g, o.b].map(function(v){ v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2]; }
  function ratio(a, b){ return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); }
  function chroma(o){ return Math.max(o.r, o.g, o.b) - Math.min(o.r, o.g, o.b); }
  // the element that paints the background behind el, and that colour
  function backdrop(el){
    for (var x = el; x && x !== document.documentElement; x = x.parentElement){
      var cs = getComputedStyle(x), bg = parse(cs.backgroundColor);
      if (bg && bg.a > 0.55) return { el: x, c: bg };
      if (cs.backgroundImage && cs.backgroundImage !== 'none'){
        if (!/gradient/.test(cs.backgroundImage)) return null; // a picture: can't judge
        var stops = (cs.backgroundImage.match(/rgba?\([^)]+\)/g) || []).map(parse).filter(function(s){ return s && s.a > 0.55; });
        if (stops.length){
          var avg = { r:0, g:0, b:0, a:1 }; stops.forEach(function(s){ avg.r += s.r / stops.length; avg.g += s.g / stops.length; avg.b += s.b / stops.length; });
          return { el: x, c: avg, grad: true };
        }
      }
    }
    return { el: document.body, c: parse(getComputedStyle(document.body).backgroundColor) || { r:255, g:255, b:255, a:1 } };
  }
  function remember(el, props){
    if (!el.__cgSaved) { el.__cgSaved = {}; changed.push(el); }
    props.forEach(function(p){ if (!(p in el.__cgSaved)) el.__cgSaved[p] = [el.style.getPropertyValue(p), el.style.getPropertyPriority(p)]; });
  }
  function set(el, p, v){ el.style.setProperty(p, v, 'important'); }
  // Runs in small slices (about 10 ms each) so switching to light mode never freezes the page,
  // and skips anything already checked while visible, so later re-checks (taps, opened sections) stay cheap.
  var fixJob = 0, seenGen = 1, again = false;
  function fix(){
    if (document.documentElement.getAttribute('data-theme') !== 'light') return;
    if (busy) { again = true; return; }
    busy = true;
    var job = ++fixJob, gen = seenGen;
    var darkbg = document.documentElement.hasAttribute('data-darkbg');
    if (darkbg) {
      // pages that keep their dark background in light mode: page + containers stay see-through over it
      remember(document.body, ['background-color', 'background-image']); set(document.body, 'background-color', '#07060e'); set(document.body, 'background-image', 'none');
      var shells = document.querySelectorAll('#site-hero, .view');
      for (var si = 0; si < shells.length; si++) { remember(shells[si], ['background-color', 'background-image']); set(shells[si], 'background-color', 'transparent'); set(shells[si], 'background-image', 'none'); }
    }
    // white cards become pearl with a lavender border
    var cards = darkbg ? document.body.querySelectorAll('div, section, article, aside, details, summary, figure, a, button, li, nav, header, footer') : [];
    var els = document.body.querySelectorAll('*');
    var ci = 0, i = 0;
    function card(el){
      if (el.__cgPearl || el.__cgCard === gen || /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) return;
      if (!el.getClientRects().length) return; // hidden for now: checked when it shows
      el.__cgCard = gen;
      if (el.closest('#vpn-sidebar, svg, [data-cg-skip]')) return;
      var ecs = getComputedStyle(el), ebg = parse(ecs.backgroundColor);
      if (!ebg || ebg.a < 0.9 || ebg.r < 240 || ebg.g < 238 || ebg.b < 236 || chroma(ebg) > 14) return;
      if (el.getBoundingClientRect().width < 120) return;
      el.__cgPearl = true;
      remember(el, ['background-color', 'border-color', 'box-shadow']);
      set(el, 'background-color', '#faf7f2');
      if (parseFloat(ecs.borderTopWidth) + parseFloat(ecs.borderLeftWidth) > 0) set(el, 'border-color', 'rgba(124,58,237,0.24)');
      if (el.getBoundingClientRect().height > 60) set(el, 'box-shadow', '0 1px 0 rgba(255,255,255,0.6) inset, 0 14px 34px -22px rgba(0,0,0,0.65)');
    }
    function text(e){
      if (e.__cgText === gen || /^(SCRIPT|STYLE|SVG|PATH|VIDEO|CANVAS|IMG|IFRAME|OPTION)$/i.test(e.tagName)) return;
      var has = false;
      for (var n = e.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 && /[A-Za-z0-9]{2}/.test(n.textContent)) { has = true; break; }
      if (!has || !e.getClientRects().length) return;
      e.__cgText = gen;
      if (e.closest('svg,[data-cg-skip],#vpn-sidebar')) return; // the sidebar has its own light styles
      var cs = getComputedStyle(e);
      if (cs.visibility === 'hidden' || +cs.opacity < 0.3) { e.__cgText = 0; return; }
      var fc = parse(cs.webkitTextFillColor && !/rgba\(0, 0, 0, 0\)/.test(cs.webkitTextFillColor) ? cs.webkitTextFillColor : cs.color);
      if (!fc || fc.a < 0.2) return; // gradient text (transparent fill) is left alone
      var bd = backdrop(e); if (!bd || !bd.c) return;
      var fl = lum(fc), bl = lum(bd.c);
      if (ratio(fl, bl) >= 3) return;
      if (bl < 0.2 && chroma(bd.c) < 70 && bd.el !== document.body){
        // dark grey/black box in light mode → light card
        remember(bd.el, ['background-color', 'background-image', 'border-color']);
        set(bd.el, 'background-color', '#ffffff'); set(bd.el, 'background-image', 'none'); set(bd.el, 'border-color', 'rgba(30,20,70,0.14)');
        if (fl > 0.45){ remember(e, ['color', '-webkit-text-fill-color']); set(e, 'color', '#14112a'); set(e, '-webkit-text-fill-color', '#14112a'); }
      } else if (bl < 0.45){
        // coloured or dark box → white text
        remember(e, ['color', '-webkit-text-fill-color']); set(e, 'color', '#ffffff'); set(e, '-webkit-text-fill-color', '#ffffff');
      } else {
        // light box with light text → dark text
        remember(e, ['color', '-webkit-text-fill-color']); set(e, 'color', '#14112a'); set(e, '-webkit-text-fill-color', '#14112a');
      }
    }
    (function step(){
      if (job !== fixJob || document.documentElement.getAttribute('data-theme') !== 'light') { busy = false; return; }
      var t0 = performance.now();
      while (ci < cards.length && performance.now() - t0 < 10) card(cards[ci++]);
      while (ci >= cards.length && i < els.length && performance.now() - t0 < 10) text(els[i++]);
      if (ci < cards.length || i < els.length) { setTimeout(step, 0); return; }
      busy = false;
      if (again) { again = false; schedule(200); }
    })();
  }
  function revert(){
    fixJob++; seenGen++; busy = false; again = false; clearTimeout(timer);
    changed.forEach(function(el){ el.__cgPearl = false; });
    changed.forEach(function(el){
      var s = el.__cgSaved; if (!s) return;
      for (var p in s){ if (s[p][0]) el.style.setProperty(p, s[p][0], s[p][1]); else el.style.removeProperty(p); }
      el.__cgSaved = null;
    });
    changed = [];
  }
  function schedule(ms){ clearTimeout(timer); timer = setTimeout(fix, ms); }
  document.addEventListener('vpn-theme-change', function(ev){ if (ev.detail === 'light') schedule(120); else revert(); });
  function start(){
    schedule(700); setTimeout(fix, 2200);
    new MutationObserver(function(){ if (!busy) schedule(500); }).observe(document.body, { childList:true, subtree:true });
    // a section or panel becoming visible (class / open / hidden changes) gets checked too
    new MutationObserver(function(){ if (!busy) schedule(400); }).observe(document.body, { attributes:true, subtree:true, attributeFilter:['class','open','hidden'] });
    // sections that open later (details, tabs, views) get checked when they appear
    document.addEventListener('click', function(){ schedule(350); }, true);
    document.addEventListener('toggle', function(){ schedule(200); }, true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

/* "Close open cards": when 2+ cards the visitor opened are open, a small pill appears at the bottom.
   One tap closes them all. Cards that are open by design (e.g. "Explain it like I'm 5") never count. */
(function(){
  var userOpened = new Set(), btn = null, timer = null, lastUser = 0;
  function visible(el){ return el && el.isConnected && el.getClientRects().length > 0; }
  // custom (non-<details>) expanders used around the site: [is open?, close it]
  var CUSTOM = [
    ['.pep-idx-body', function(e){ return e.style.display === 'block'; }, function(e){ e.style.display = 'none'; var c = e.closest('.pep-idx-card'), a = c && c.querySelector('.pa'); if (a) a.textContent = '▼'; }],
    ['.bb-body.open', function(){ return true; }, function(e){ e.classList.remove('open'); var t = e.previousElementSibling; if (t && t.classList.contains('bb-toggle')) t.textContent = '▼ Read more'; }],
    ['.qa-dropdown.open', function(){ return true; }, function(e){ e.classList.remove('open'); }],
    ['#glowrillaLabPanel.open', function(){ return true; }, function(e){ e.classList.remove('open'); }],
    ['#janoshik-body', function(e){ return e.style.display === 'block'; }, function(){ var b = document.getElementById('janoshik-btn'); if (b) b.click(); }]
  ];
  function openList(){
    var list = [];
    userOpened.forEach(function(d){
      if (!d.open || !visible(d)) { if (!d.open) userOpened.delete(d); return; }
      // a card inside another open card counts once (the outer one)
      var outer = d.parentElement && d.parentElement.closest('details[open]');
      if (outer && userOpened.has(outer)) return;
      if (d.closest('.pep-idx-body, .bb-body, .qa-dropdown, #glowrillaLabPanel, #janoshik-body')) return; // inside a card that already counts
      list.push(['d', d]);
    });
    CUSTOM.forEach(function(c){
      document.querySelectorAll(c[0]).forEach(function(e){ if (visible(e) && c[1](e)) list.push(['c', e, c[2]]); });
    });
    return list;
  }
  function closeAll(){
    openList().forEach(function(x){ if (x[0] === 'c') x[2](x[1]); });
    userOpened.forEach(function(d){ d.open = false; }); // includes cards nested inside other cards
    userOpened.clear(); update();
  }
  function make(){
    btn = document.createElement('button'); btn.type = 'button'; btn.id = 'vpn-close-cards'; btn.setAttribute('data-px-skip', ''); btn.setAttribute('data-cg-skip', '');
    btn.onclick = closeAll;
    var st = document.createElement('style');
    st.textContent = '#vpn-close-cards{position:fixed;left:50%;bottom:calc(18px + env(safe-area-inset-bottom));transform:translate(-50%,20px);z-index:2147483000;display:inline-flex;align-items:center;gap:0.45rem;padding:0.7rem 1.1rem;border-radius:999px;border:1px solid rgba(255,255,255,0.16);background:rgba(14,12,24,0.94);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);color:#f1f3fb;font:700 0.9rem/1 Inter,system-ui,-apple-system,"Segoe UI",sans-serif;letter-spacing:0;box-shadow:0 14px 34px -12px rgba(0,0,0,0.7);cursor:pointer;opacity:0;pointer-events:none;transition:opacity .2s,transform .2s;}'
      + '#vpn-close-cards.on{opacity:1;pointer-events:auto;transform:translate(-50%,0);}'
      + '#vpn-close-cards:hover{border-color:rgba(255,47,168,0.6);}'
      + '#vpn-close-cards b{display:grid;place-items:center;width:1.4rem;height:1.4rem;border-radius:50%;background:linear-gradient(135deg,#ff2fa8,#9a5cff);color:#fff;font-size:0.75rem;}'
      + 'html[data-theme="light"] #vpn-close-cards{background:rgba(255,255,255,0.96);color:#14112a;border-color:rgba(30,20,70,0.16);}'
      + 'body.has-bnav #vpn-close-cards{bottom:calc(76px + env(safe-area-inset-bottom));}'
      + '@media print{#vpn-close-cards{display:none !important;}}';
    document.head.appendChild(st); document.body.appendChild(btn);
  }
  function update(){
    if (!btn) make();
    var n = openList().length;
    var nav = document.getElementById('vpn-bottom-nav');
    document.body.classList.toggle('has-bnav', !!(nav && nav.getClientRects().length && getComputedStyle(nav).display !== 'none'));
    if (n >= 2){ btn.innerHTML = '<b>✕</b>Close ' + n + ' open cards'; btn.classList.add('on'); }
    else btn.classList.remove('on');
  }
  function soon(){ clearTimeout(timer); timer = setTimeout(update, 120); }
  function start(){
    document.addEventListener('toggle', function(e){
      var d = e.target; if (!d || d.tagName !== 'DETAILS') return;
      // only cards opened by a tap/key in the last second count (not ones that start open or are built open)
      if (d.open) { if (Date.now() - lastUser < 1000) userOpened.add(d); } else userOpened.delete(d);
      soon();
    }, true);
    ['pointerdown','keydown','touchstart'].forEach(function(t){ document.addEventListener(t, function(){ lastUser = Date.now(); }, { capture:true, passive:true }); });
    document.addEventListener('click', function(){ setTimeout(soon, 50); }, true);
    window.addEventListener('hashchange', soon);
    update();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

/* ── LANGUAGE (Google Translate) ─────────────────────────────────────────
   Nothing is sent to Google until someone picks a language. The choice is kept in
   Google's own "googtrans" cookie, so every page opens already translated; "English"
   clears it. While translated, a small bar warns that dose and warning wording can be
   wrong and offers a one-tap way back to English.
   API: window.vpnLangList, window.vpnLangCurrent(), window.vpnSetLang(code),
        window.vpnLangSelect() → a ready-made <select>. */
(function(){
  var LANGS = [['en','English'],['es','Español'],['pt','Português'],['fr','Français'],['de','Deutsch'],['it','Italiano'],
    ['pl','Polski'],['ru','Русский'],['tr','Türkçe'],['ar','العربية'],['hi','हिन्दी'],['vi','Tiếng Việt'],['tl','Filipino'],
    ['zh-CN','中文 (简体)'],['ja','日本語'],['ko','한국어']];
  window.vpnLangList = LANGS;
  function cookieLang(){ var m = document.cookie.match(/(?:^|;\s*)googtrans=\/[^\/]*\/([^;]+)/); return m ? decodeURIComponent(m[1]) : 'en'; }
  function current(){ var c = cookieLang(); return c && c !== 'en' ? c : 'en'; }
  window.vpnLangCurrent = current;
  function setCookie(v){
    var host = location.hostname, exp = v ? '' : ';expires=Thu, 01 Jan 1970 00:00:00 GMT', val = v ? '/en/' + v : '';
    document.cookie = 'googtrans=' + val + ';path=/' + exp;
    if (host && host.indexOf('.') > -1 && !/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      document.cookie = 'googtrans=' + val + ';path=/;domain=' + host + exp;
      document.cookie = 'googtrans=' + val + ';path=/;domain=.' + host.replace(/^www\./, '') + exp;
    }
  }
  var loading = false;
  function load(){
    if (loading || window.google && google.translate && google.translate.TranslateElement) return;
    loading = true;
    if (!document.getElementById('google_translate_element')) {
      var d = document.createElement('div'); d.id = 'google_translate_element'; d.style.display = 'none'; document.body.appendChild(d);
    }
    window.vpnGTInit = function(){
      new google.translate.TranslateElement({ pageLanguage: 'en', autoDisplay: false }, 'google_translate_element');
    };
    var s = document.createElement('script');
    s.src = 'https://translate.google.com/translate_a/element.js?cb=vpnGTInit';
    s.onerror = function(){ loading = false; toast('Translation needs an internet connection'); };
    document.head.appendChild(s);
  }
  function pickInWidget(code, tries){
    var sel = document.querySelector('#google_translate_element select.goog-te-combo');
    if (sel && sel.options.length > 1) { sel.value = code; sel.dispatchEvent(new Event('change')); return; }
    if ((tries || 0) < 60) setTimeout(function(){ pickInWidget(code, (tries || 0) + 1); }, 150);
  }
  function setLang(code){
    if (!code || code === 'en') {
      if (current() === 'en') return;
      setCookie(null); location.reload(); return;
    }
    setCookie(code); load(); pickInWidget(code); syncAll(); showBar();
  }
  window.vpnSetLang = setLang;

  function syncAll(){ var c = current(); [].forEach.call(document.querySelectorAll('select.vpn-lang-select'), function(s){ s.value = c; }); }
  window.vpnLangSelect = function(){
    var s = document.createElement('select'); s.className = 'vpn-lang-select notranslate'; s.setAttribute('translate', 'no');
    s.setAttribute('aria-label', 'Language');
    LANGS.forEach(function(l){ var o = document.createElement('option'); o.value = l[0]; o.textContent = l[1]; s.appendChild(o); });
    s.value = current();
    s.addEventListener('change', function(){ setLang(s.value); });
    return s;
  };

  function toast(msg){
    var t = document.getElementById('vt-text-toast'); if (!t) return;
    t.textContent = msg; t.classList.add('show'); setTimeout(function(){ t.classList.remove('show'); }, 2200);
  }
  function showBar(){
    if (current() === 'en') return;
    var b = document.getElementById('vpn-lang-bar');
    if (!b) {
      b = document.createElement('div'); b.id = 'vpn-lang-bar'; b.setAttribute('data-vt-skip', '');
      b.innerHTML = '<span translate="yes" class="">🌐 Google translation: doses and warnings may be wrong. Check the English before acting on them.</span>'
        + '<button type="button" data-l="en" class="notranslate" translate="no">Show English</button><button type="button" data-l="x" aria-label="Hide this note">✕</button>';
      b.addEventListener('click', function(e){
        var x = e.target.closest('button'); if (!x) return;
        if (x.getAttribute('data-l') === 'en') setLang('en'); else { b.remove(); try { sessionStorage.setItem('vpn_lang_bar_hide', '1'); } catch (er) {} }
      });
      document.body.appendChild(b);
    }
  }
  function style(){
    if (document.getElementById('vpn-lang-style')) return;
    var s = document.createElement('style'); s.id = 'vpn-lang-style';
    s.textContent =
      /* hide Google's own banner/tooltips and stop it pushing the page down */
      '.goog-te-banner-frame,iframe.skiptranslate,#goog-gt-tt,.goog-te-balloon-frame,.goog-tooltip,.VIpgJd-ZVi9od-ORHb-OEVmcd,.VIpgJd-ZVi9od-aZ2wEe-wOHMyf{display:none!important;}'
      + 'html,body{top:0!important;position:static;}'
      + '.goog-text-highlight{background:none!important;box-shadow:none!important;}'
      + 'font[style]{background:none!important;box-shadow:none!important;}'
      + '#vpn-lang-bar{position:fixed;left:50%;transform:translateX(-50%);right:auto;bottom:calc(18px + env(safe-area-inset-bottom,0px));z-index:9990;display:flex;align-items:center;gap:8px;max-width:min(560px,calc(100vw - 110px));padding:8px 8px 8px 12px;border-radius:12px;'
      +   'background:rgba(12,8,30,0.97);border:1px solid rgba(255,190,80,0.55);box-shadow:0 10px 30px -10px rgba(0,0,0,0.7);color:#ffe6b8;font:600 12.5px/1.35 Inter,system-ui,sans-serif;}'
      + '#vpn-lang-bar{flex-wrap:wrap;}#vpn-lang-bar span{flex:1 1 100%;min-width:0;}#vpn-lang-bar button[data-l="en"]{margin-left:auto;}'
      + '@media (max-width:900px){#vpn-lang-bar{transform:none;left:10px;right:62px;max-width:none;bottom:calc(18px + env(safe-area-inset-bottom,0px));font-size:12px;}body:has(#vpn-bottom-nav) #vpn-lang-bar{bottom:calc(76px + env(safe-area-inset-bottom,0px));}}'
      + '#vpn-lang-bar button{flex-shrink:0;border:1px solid rgba(255,190,80,0.6);background:rgba(255,190,80,0.12);color:#ffe6b8;border-radius:8px;padding:7px 10px;font:700 12px/1 Inter,system-ui,sans-serif;cursor:pointer;}'
      + '#vpn-lang-bar button[data-l="x"]{padding:7px 9px;background:none;border-color:transparent;}'
      + 'html[data-theme="light"] #vpn-lang-bar{background:#fff8ea;color:#5a3b00;border-color:#d99a2b;}'
      + 'html[data-theme="light"] #vpn-lang-bar button{color:#5a3b00;border-color:#d99a2b;background:#ffefcf;}'
      + '@media print{#vpn-lang-bar{display:none!important;}}';
    document.head.appendChild(s);
  }
  function init(){
    style();
    if (current() !== 'en') {
      load();
      var hide = false; try { hide = sessionStorage.getItem('vpn_lang_bar_hide') === '1'; } catch (e) {}
      if (!hide) showBar();
    }
    /* shared ⚙ dock (pages other than home): add a Language row under the text-size row */
    var panel = document.getElementById('vt-dock-panel');
    if (panel && !panel.querySelector('.vpn-lang-select')) {
      var row = document.createElement('label'); row.className = 'vt-dock-row vt-dock-lang';
      row.innerHTML = '<span class="vt-dock-lbl">🌐</span>';
      row.appendChild(window.vpnLangSelect());
      var after = panel.querySelector('.vt-dock-row');
      if (after && after.nextSibling) panel.insertBefore(row, after.nextSibling); else panel.appendChild(row);
      var ds = document.createElement('style');
      ds.textContent = '.vt-dock-lang .vt-dock-lbl{flex:0 0 auto;font-size:16px;opacity:1;}.vt-dock-lang select{flex:1;min-width:0;padding:9px 10px;border-radius:9px;border:1px solid rgba(0,245,255,0.3);background:rgba(0,245,255,0.06);color:#d8f4ff;font:700 15px/1 Rajdhani,Arial,sans-serif;}'
        + '.vt-dock-lang select option{background:#0a0420;color:#fff;}'
        + 'html[data-theme="light"] .vt-dock-lang select{background:#fff;color:#13294b;border-color:#b08d3c;}';
      document.head.appendChild(ds);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function(){ setTimeout(init, 0); }); else setTimeout(init, 0);
})();
