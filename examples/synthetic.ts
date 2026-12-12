import { pack, type Section } from "../src/package/archive.js";
import type { Bulletin, Foot, Name, Place, Shuttle } from "../src/package/model.js";
import type { Input, Origin } from "../src/package/intake.js";
import type { Query } from "../src/navigation/journeys.js";

export const buildings: Place[] = [
  {type:"place",id:"A",floor:0,role:"terminal",opens:20,closes:200},
  {type:"place",id:"B",floor:0,role:"station",opens:20,closes:200},
  {type:"place",id:"C",floor:1,role:"gate",opens:20,closes:200},
  {type:"place",id:"D",floor:2,role:"gate",opens:20,closes:200},
];
export const titles: Name[] = [
  {type:"name",id:"A-OLD",place:"A",channel:"GUEST",title:"Old Hall",from:20,to:80},
  {type:"name",id:"A-NEW",place:"A",channel:"GUEST",title:"Elm Hall",from:80,to:200},
  {type:"name",id:"B-GUEST",place:"B",channel:"GUEST",title:"Interchange",from:20,to:200},
  {type:"name",id:"C-GUEST",place:"C",channel:"GUEST",title:"East Gate",from:20,to:200},
  {type:"name",id:"D-GUEST",place:"D",channel:"GUEST",title:"West Gate",from:20,to:200},
];
export const foot: Foot[]=[
  {type:"foot",id:"WALK",a:"A",b:"B",minutes:8,stepFree:true,from:20,to:200},
  {type:"foot",id:"STAIRS",a:"A",b:"C",minutes:11,stepFree:false,from:20,to:200},
  {type:"foot",id:"WEST",a:"B",b:"D",minutes:20,stepFree:true,from:20,to:200},
];
export const shuttle: Shuttle[]=[
  {type:"shuttle",id:"ELM",a:"B",b:"C",first:40,last:140,every:10,ride:5,stepFree:true},
];
export const bulletins: Bulletin[]=[
  {type:"bulletin",id:"WORKS",target:"ELM",from:20,to:100,message:"Use the temporary platform."},
  {type:"bulletin",id:"GUESTS",target:"C",from:30,to:150,message:"Have local passes ready."},
];

export function directories(inputs:{names?:Name[];places?:Place[]}={}) {
  return pack([{id:1,kind:"place",records:inputs.places??buildings,zipped:false},
    {id:2,kind:"name",records:inputs.names??titles,zipped:false}],1);
}
export function routes(inputs:{foot?:Foot[];shuttles?:Shuttle[];bulletins?:Bulletin[]}={}){
  const common:Section[]=[
    {id:7,kind:"foot",records:inputs.foot??foot,zipped:false},
    {id:10,kind:"shuttle",records:inputs.shuttles??shuttle,zipped:true},
    {id:11,kind:"bulletin",records:inputs.bulletins??bulletins,zipped:true},
  ];
  return pack(common,2);
}
export function synthetic():Input[] {
  return [{id:"DIRECTORY",bytes:directories()},{id:"ROUTES",bytes:routes()}];
}
export const step:Query={from:"A",to:"C",at:42,deadline:100,channel:"GUEST",kind:"step-free"};
export function memory(inputs:Input[]) {
  return async (at:Origin)=>{
    const asset=inputs.find(x=>x.id===at.bundle);
    return asset && asset.bytes.length>=at.end ? asset.bytes.subarray(at.start,at.end) : null;
  };
}
