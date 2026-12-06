import {classifyContent, tableEvidence} from './contentClassification.js';

function nodeAddress(address,path){
    return {part:address.section,path:path||'xml-offset/'+address.offset,
        ...(address.objectId!=null?{objectId:String(address.objectId)}:{})};
}
const kinds={heading:'paragraph',unsupported:'other',visibility:'field',numberRestart:'field',tocField:'field'};

// Public, versioned view (design §1). Observations are immutable. Selection defaults are not stored in HWPX.
export function inventorySnapshot(inventory,verification=null){
    const pdf=inventory.format==='pdf',sourceSha256=inventory.sourceSha256;
    const nodes=new Map(inventory.items.map(i=>[i.key??i.id,i.id]));
    const cellContexts = new Map(), tables = new Map();
    for (const item of inventory.items) {
        if (item.kind !== 'cell') continue;
        if (!tables.has(item.parent)) tables.set(item.parent, []);
        tables.get(item.parent).push(item);
    }
    for (const cells of tables.values()) {
        const context = tableEvidence({cells});
        for (const cell of cells) cellContexts.set(cell.key ?? cell.id, context(cell));
    }
    const targets=new Map(verification?.links.map(l=>[l.id,l]));
    const problems=new Map();
    for(const issue of verification?.issues||[])if(issue.id)problems.set(issue.id,issue);
    return {schemaVersion:1,analysisVersion:'report-content/1',documentId:sourceSha256,sourceFormat:inventory.format,sourceSha256,
        scope:pdf?'pdf-pages/'+inventory.pages.join(','):'native-document',draftSha256:verification?.candidateSha256??null,savedRevision:null,
        items:inventory.items.map(item=>{
            const {id,kind,parent,source,basis,key,role,text,confidence,classification,selection,libraryMatch,...facts}=item;
            const target=targets.get(id),issue=problems.get(id),ownerId=nodes.get(parent)??null;
            const observed=source.fragments||[source];
            const formatRole=role||kind;
            const evidence=typeof text==='string'?classifyContent(text,formatRole,cellContexts.get(kind==='cell' ? key??id : parent)):{contentRole:'context'};
            return {itemId:id,kind:kinds[kind]||kind,ownerId,
                observations:observed.map((_,i)=>id+'/observation/'+i),
                sources:observed.map(o=>pdf?{pdf:{page:source.page,bbox:o.bbox}}:{native:nodeAddress(source,key)}),
                links:ownerId?[{relation:'containedBy',to:ownerId}]:[],
                classification:{formatRole,contentRole:evidence.contentRole,reuse:'unknown',basis:[basis||'hwpx-node'],
                    confidence:confidence==='observed'?'high':'medium',origin:pdf?'rule':'structure'},
                selection:{selected:false,by:'default'},library:{match:'unreviewed',entryId:null},
                binding:target?'bound':!verification?'pending':issue?.code==='missing'?'missing':'ambiguous',
                targets:target?(target.addresses||[target.address]).map(a=>nodeAddress(a)):[],
                facts:{...facts,observedKind:kind,text,observationParts:source.fragments,verification:target?.status||issue?.code,
                    hasMeasurement:evidence.dataEvidence!=null,contentEvidence:evidence.dataEvidence||evidence.uncertainEvidence,normalizedRange:target?.normalizedRange}
            };
        }),reportReady:false,supervisorAccepted:false};
}
