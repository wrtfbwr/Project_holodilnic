import React,{useState} from "react"
import {createRoot} from "react-dom/client"
import {Refrigerator,BookOpen,ChartColumn,History,Plus,Search,ArrowRight,ChevronRight,CircleAlert,ArrowRightLeft,X} from "lucide-react"
import art from "./burrito.png"
import "@fontsource/manrope/latin-700.css"
import "@fontsource/manrope/cyrillic-700.css"
import "@fontsource/manrope/cyrillic-800.css"
import "./style.css"

type Batch=[string,string,string,number,string,number]
const seed:Batch[]=[
 ["🥛","Молоко","Молочные продукты",500,"мл",-3],
 ["🧀","Сыр Гауда","Сыры",200,"г",-1],
 ["🧀","Сыр Гауда","Сыры",100,"г",10],
 ["🥓","Бекон","Мясные изделия",120,"г",0],
 ["🫓","Тортилья","Хлеб и выпечка",4,"шт.",1],
 ["🥚","Яйца","Яйца",8,"шт.",9],
 ["🥑","Авокадо","Фрукты",2,"шт.",4],
 ["🍚","Рис","Крупы",800,"г",182],
 ["🍅","Помидоры","Овощи",450,"г",Infinity]]
const today=Date.UTC(2026,11,21), day=86400000
function status(d:number){
 if(d<0)return "Просрочено"
 if(!d)return "Сегодня"
 if(d===1)return "Завтра"
 if(!isFinite(d))return "Срок не указан"
 if(d===182)return "Ещё 6 месяцев"
 return "Ещё "+d+" "+({one:"день",few:"дня",many:"дней"}[new Intl.PluralRules("ru").select(d)]||"дней")
}
function App(){
 const [data,set]=useState(seed),[query,search]=useState(""),[filter,choose]=useState(0),[sort,order]=useState(0),[modal,open]=useState("")
 const groups=Array.from(new Set(data.map(b=>b[1]))).map(name=>{
 const parts=data.filter(b=>b[1]===name),[icon,,category,,unit]=parts[0]
 const sum=(list:Batch[])=>+list.reduce((s,b)=>s+b[3],0).toFixed(3)
 const d=Math.min(...parts.map(b=>b[5])),bad=sum(parts.filter(b=>b[5]<0))
 return {name,icon,category,unit,parts,d,bad,qty:sum(parts),soon:parts.some(b=>b[5]>=0&&b[5]<=2)}
 })
 const expired=groups.filter(g=>g.bad), lists=[groups,groups.filter(g=>g.soon),expired]
 const rows=lists[filter].filter(g=>g.name.toLowerCase().includes(query.trim().toLowerCase()))
 if(sort)rows.sort((a,b)=>sort===1?a.d-b.d:a.name.localeCompare(b.name,"ru"))
 const detail=groups.find(g=>"@"+g.name===modal)
 const close=()=>open("")
 const warning=expired.map(g=><div key={g.name}>{g.name} · {g.bad} {g.unit}</div>)
 return <>
 <header><section><strong><svg width="35" height="35" viewBox="0 0 36 36" fill="#dbfa89"><path d="M2 15h32v6q0 12-11 12H13Q2 33 2 21zm15-3Q5 13 5 2q12 0 12 10m2 0Q20 0 34 1 32 13 19 12"/></svg>FoodStock</strong>
 <nav>{[Refrigerator,BookOpen,ChartColumn,History].map((Icon,i)=><button key={i} className={!i?"active":""} onClick={()=>i?open(["","Рецепты","Аналитика","История"][i]):(search(""),choose(0),order(0))}><Icon/>{["Холодильник","Рецепты","Аналитика","История"][i]}</button>)}</nav>
 <b>Александр <i>АС</i></b></section></header>
 <main><section><div><h1>Холодильник</h1>Общие запасы · 21 декабря</div><button className="primary" onClick={()=>open("Добавить продукты")}><Plus/>Добавить продукты</button></section>
 <article><div className="tools"><label><Search/><input placeholder="Найти продукт" type="search" value={query} onChange={e=>search(e.target.value)}/></label>
 <button onClick={()=>order((sort+1)%3)} title="Переключить сортировку"><ArrowRightLeft/>{["По сроку","По названию","Исходный порядок"][sort]}</button></div>
 <div className="filters">{["Все","Скоро истекает","Просрочено"].map((t,i)=><button key={t} className={filter===i?"primary":""} onClick={()=>choose(i)}>{t} <span>{lists[i].length}</span></button>)}</div>
 <small className="row"><span>Продукт</span><span>Остаток</span><span>Срок годности</span></small>
 {rows.map(g=><button key={g.name} className="row" onClick={()=>open("@"+g.name)}><strong><i>{g.icon==="🫓"?<svg viewBox="0 0 32 32" width="80%"><circle cx="16" cy="16" r="14" fill="#ffdfa0" stroke="#e4b770"/><path d="M7 17L17 7M9 22L22 9M14 25L25 14" stroke="#db9c54" strokeWidth="2" strokeLinecap="round"/></svg>:g.icon}</i><div>{g.name}<sub>{g.category}</sub></div></strong>{g.qty} {g.unit}<span className={"pill "+(g.bad?"red":g.soon?"yellow":isFinite(g.d)?"green":"gray")}>● {g.bad&&g.bad<g.qty?g.bad+" "+g.unit+" просрочено":status(g.d)}</span><ChevronRight/></button>)}
 {!rows.length&&<p>Продуктов не найдено</p>}</article>
 <aside><div className="recipe"><small>Из ваших запасов</small><img src={art} alt="Буррито"/><h2>Буррито на завтрак</h2>15 мин · Хватит на 3 порц. · 151 ₽/порц.<button className="primary" onClick={()=>open("Буррито на завтрак")}>Открыть рецепт <ArrowRight/></button></div>
 {!!expired.length&&<div className="alert"><strong><CircleAlert/>Срок годности истёк</strong>{warning}<button onClick={()=>open("Списать просроченное")}>Списать просроченное <ArrowRight/></button></div>}</aside></main>
 {modal&&<dialog ref={el=>{if(el&&!el.open)el.showModal()}} onCancel={close}><button className="close" aria-label="Закрыть" onClick={close}><X/></button><h2>{detail?.name||modal}</h2>
 {detail?detail.parts.map((b,i)=><p key={i}>{b[3]} {b[4]} · {status(b[5])}</p>):modal==="Списать просроченное"?<>{warning}<button className="primary" onClick={()=>{set(data.filter(b=>b[5]>=0));close()}}>Подтвердить списание</button></>:modal==="Добавить продукты"?<form onSubmit={e=>{
 e.preventDefault()
 const f=new FormData(e.currentTarget),n=String(f.get("name")).trim(),u=String(f.get("unit")),q=Number(f.get("qty")),date=String(f.get("date"))
 const existing=groups.find(g=>g.name.toLowerCase()===n.toLowerCase())
 if(!n||existing&&existing.unit!==u||u==="шт."&&!Number.isInteger(q))return alert("Проверьте название, количество и единицу измерения продукта")
 set([[existing?.icon||"🍽️",existing?.name||n,existing?.category||"Прочее",q,u,date?(Date.parse(date)-today)/day:Infinity],...data]);search("");choose(0);close()
 }}>Название<input name="name" required/>Количество<input required type="number" min=".001" step=".001" name="qty"/><select name="unit"><option>г</option><option>мл</option><option>шт.</option></select>Годен до (необязательно)<input type="date" name="date"/><button className="primary">Добавить</button></form>:modal==="Буррито на завтрак"?<><img src={art} alt=""/><p>На 3 порции возьмите 3 тортильи, 3 яйца, 120 г бекона, авокадо и помидор.</p>Обжарьте бекон, добавьте яйца и перемешайте. Выложите начинку с овощами на тортильи, сверните и подрумяньте.</>:<p>Этот раздел появится в следующей версии.</p>}</dialog>}
 </>
}
createRoot(document.getElementById("root")!).render(<App/>)

