import type { PrivateCLI } from "@astralops/protocol";
import { SlidersHorizontal, ChevronDown } from "lucide-react";

export type AgentPrefs={model:string;mode:string;effort:string};
type Option={id:string;label:string;isDefault?:boolean};
export type AgentCatalog={models:(Option&{efforts:string[]})[];modes:Option[]};
export const defaultPrefs:AgentPrefs={model:"",mode:"",effort:""};
export const emptyCatalog:AgentCatalog={models:[],modes:[]};
const effortLabels:Record<string,string>={none:"Без рассуждения",minimal:"Минимальный",low:"Низкий",medium:"Средний",high:"Высокий",xhigh:"Очень высокий",max:"Максимальный"};

export function AgentSettings({client,catalog,value,change,disabled}:{client:PrivateCLI;catalog:AgentCatalog;value:AgentPrefs;change:(p:AgentPrefs)=>void;disabled:boolean}){
  const model=catalog.models.find(m=>value.model?m.id===value.model:m.isDefault);
  const automatic=catalog.models.find(m=>m.isDefault);
  const mode=catalog.modes.find(m=>m.id===value.mode)?.label || value.mode || (client==="codex"?"Спросить при запросе":"Правила CLI");
  const autoModel=automatic && automatic.id!=="default"?automatic.label+" · по умолчанию":"По умолчанию в CLI";
  return <details className="agent-settings"><summary aria-label="Настройки агента"><SlidersHorizontal size={14}/><span>Настройки</span>
      <span className="agent-setting-value">{model?.label||value.model||"Модель CLI"} · {mode}</span><ChevronDown size={13}/></summary>
    <div className="agent-fields"><label>Модель<select aria-label="Модель" value={value.model} disabled={disabled || !catalog.models.length && !value.model}
      onChange={e=>change({...value,model:e.target.value,effort:""})}><option value="">{autoModel}</option>
      {value.model && !catalog.models.some(m=>m.id===value.model) && <option>{value.model}</option>}
      {catalog.models.filter(m=>m.id!=="default" || value.model==="default").map(m=><option key={m.id} value={m.id}>{m.label}</option>)}</select></label>
    <label>Разрешения<select aria-label="Разрешения" value={value.mode} disabled={disabled || !catalog.modes.length && !value.mode} onChange={e=>change({...value,mode:e.target.value})}>
      <option value="">{client==="codex"?"Спросить при запросе":"Правила CLI"}</option>
      {value.mode && !catalog.modes.some(m=>m.id===value.mode) && <option>{value.mode}</option>}
      {catalog.modes.map(m=><option key={m.id} value={m.id}>{m.label}</option>)}</select></label>
    {!!(model?.efforts.length||value.effort) && <label>Уровень рассуждения<select aria-label="Уровень рассуждения" value={value.effort} disabled={disabled} onChange={e=>change({...value,effort:e.target.value})}>
      <option value="">Как в CLI</option>{[...new Set([...(model?.efforts||[]),...(value.effort?[value.effort]:[])])].map(v=><option key={v} value={v}>{effortLabels[v]||v}</option>)}</select></label>}
    </div>
    <small>{!catalog.models.length?"Список моделей пока недоступен. Проверьте вход и синхронизируйте CLI.":value.mode==="auto" && client==="codex"?"Codex сам проверяет запросы разрешений. Вопросы по задаче остаются в чате.":"Параметры сохраняются в этой переписке и применяются к следующему сообщению."}</small>
  </details>;
}
