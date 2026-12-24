export namespace domain {
	
	export class ActivityLock {
	    pid: number;
	    lockType: string;
	    mode: string;
	    granted: boolean;
	    relation: string;
	    database: string;
	    transaction: string;
	    user: string;
	    query: string;
	    blockedBy: number[];
	
	    static createFrom(source: any = {}) {
	        return new ActivityLock(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.pid = source["pid"];
	        this.lockType = source["lockType"];
	        this.mode = source["mode"];
	        this.granted = source["granted"];
	        this.relation = source["relation"];
	        this.database = source["database"];
	        this.transaction = source["transaction"];
	        this.user = source["user"];
	        this.query = source["query"];
	        this.blockedBy = source["blockedBy"];
	    }
	}
	export class ActivitySession {
	    pid: number;
	    user: string;
	    database: string;
	    application: string;
	    client: string;
	    backendType: string;
	    state: string;
	    waitEventType: string;
	    waitEvent: string;
	    query: string;
	    backendStart: number;
	    xactStart: number;
	    queryStart: number;
	    stateChange: number;
	    blockedBy: number[];
	    own: boolean;
	
	    static createFrom(source: any = {}) {
	        return new ActivitySession(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.pid = source["pid"];
	        this.user = source["user"];
	        this.database = source["database"];
	        this.application = source["application"];
	        this.client = source["client"];
	        this.backendType = source["backendType"];
	        this.state = source["state"];
	        this.waitEventType = source["waitEventType"];
	        this.waitEvent = source["waitEvent"];
	        this.query = source["query"];
	        this.backendStart = source["backendStart"];
	        this.xactStart = source["xactStart"];
	        this.queryStart = source["queryStart"];
	        this.stateChange = source["stateChange"];
	        this.blockedBy = source["blockedBy"];
	        this.own = source["own"];
	    }
	}
	export class ActivitySnapshot {
	    serverNow: number;
	    sessions: ActivitySession[];
	    locks: ActivityLock[];
	
	    static createFrom(source: any = {}) {
	        return new ActivitySnapshot(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.serverNow = source["serverNow"];
	        this.sessions = this.convertValues(source["sessions"], ActivitySession);
	        this.locks = this.convertValues(source["locks"], ActivityLock);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class CSVColumnMapping {
	    csvIndex: number;
	    column: string;
	
	    static createFrom(source: any = {}) {
	        return new CSVColumnMapping(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.csvIndex = source["csvIndex"];
	        this.column = source["column"];
	    }
	}
	export class CSVOptions {
	    delimiter: string;
	    hasHeader: boolean;
	    emptyAsNull: boolean;
	
	    static createFrom(source: any = {}) {
	        return new CSVOptions(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.delimiter = source["delimiter"];
	        this.hasHeader = source["hasHeader"];
	        this.emptyAsNull = source["emptyAsNull"];
	    }
	}
	export class CSVPreview {
	    path: string;
	    delimiter: string;
	    headers: string[];
	    rows: string[][];
	    rowCount: number;
	
	    static createFrom(source: any = {}) {
	        return new CSVPreview(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.delimiter = source["delimiter"];
	        this.headers = source["headers"];
	        this.rows = source["rows"];
	        this.rowCount = source["rowCount"];
	    }
	}
	export class ColumnType {
	    dbTypeName: string;
	    category: string;
	    isArray: boolean;
	    nullable: boolean;
	
	    static createFrom(source: any = {}) {
	        return new ColumnType(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.dbTypeName = source["dbTypeName"];
	        this.category = source["category"];
	        this.isArray = source["isArray"];
	        this.nullable = source["nullable"];
	    }
	}
	export class ColumnDef {
	    name: string;
	    type: ColumnType;
	    nullable: boolean;
	    sourceTable?: number;
	    sourceColumn?: number;
	
	    static createFrom(source: any = {}) {
	        return new ColumnDef(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.type = this.convertValues(source["type"], ColumnType);
	        this.nullable = source["nullable"];
	        this.sourceTable = source["sourceTable"];
	        this.sourceColumn = source["sourceColumn"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class SSHTunnel {
	    enabled?: boolean;
	    host?: string;
	    port?: number;
	    user?: string;
	    auth?: string;
	    keyPath?: string;
	    hostKey?: string;
	
	    static createFrom(source: any = {}) {
	        return new SSHTunnel(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.enabled = source["enabled"];
	        this.host = source["host"];
	        this.port = source["port"];
	        this.user = source["user"];
	        this.auth = source["auth"];
	        this.keyPath = source["keyPath"];
	        this.hostKey = source["hostKey"];
	    }
	}
	export class SSLSettings {
	    rootCert?: string;
	    cert?: string;
	    key?: string;
	
	    static createFrom(source: any = {}) {
	        return new SSLSettings(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.rootCert = source["rootCert"];
	        this.cert = source["cert"];
	        this.key = source["key"];
	    }
	}
	export class ConnProfile {
	    id: string;
	    name: string;
	    folder?: string;
	    kind: string;
	    host: string;
	    port: number;
	    user: string;
	    database: string;
	    sslMode: string;
	    environment?: string;
	    options: Record<string, string>;
	    ssl: SSLSettings;
	    ssh: SSHTunnel;
	
	    static createFrom(source: any = {}) {
	        return new ConnProfile(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.folder = source["folder"];
	        this.kind = source["kind"];
	        this.host = source["host"];
	        this.port = source["port"];
	        this.user = source["user"];
	        this.database = source["database"];
	        this.sslMode = source["sslMode"];
	        this.environment = source["environment"];
	        this.options = source["options"];
	        this.ssl = this.convertValues(source["ssl"], SSLSettings);
	        this.ssh = this.convertValues(source["ssh"], SSHTunnel);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ConnectionTestResult {
	    ok: boolean;
	    message: string;
	
	    static createFrom(source: any = {}) {
	        return new ConnectionTestResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.ok = source["ok"];
	        this.message = source["message"];
	    }
	}
	export class ResultSchema {
	    columns: ColumnDef[];
	
	    static createFrom(source: any = {}) {
	        return new ResultSchema(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.columns = this.convertValues(source["columns"], ColumnDef);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class DryRunResult {
	    rowsAffected: number;
	    estimated: boolean;
	    note?: string;
	    preview: ResultSchema;
	    previewRows: any[][];
	    previewBefore?: any[][];
	    error?: string;
	
	    static createFrom(source: any = {}) {
	        return new DryRunResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.rowsAffected = source["rowsAffected"];
	        this.estimated = source["estimated"];
	        this.note = source["note"];
	        this.preview = this.convertValues(source["preview"], ResultSchema);
	        this.previewRows = source["previewRows"];
	        this.previewBefore = source["previewBefore"];
	        this.error = source["error"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ExplorerDatabase {
	    name: string;
	
	    static createFrom(source: any = {}) {
	        return new ExplorerDatabase(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	    }
	}
	export class ExplorerObject {
	    name: string;
	    schema: string;
	    kind: string;
	
	    static createFrom(source: any = {}) {
	        return new ExplorerObject(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.schema = source["schema"];
	        this.kind = source["kind"];
	    }
	}
	export class ExplorerSchema {
	    name: string;
	
	    static createFrom(source: any = {}) {
	        return new ExplorerSchema(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	    }
	}
	export class ForeignKeyLink {
	    name: string;
	    tableOid: number;
	    schema: string;
	    table: string;
	    columns: number[];
	    columnNames: string[];
	    referencedTableOid: number;
	    referencedSchema: string;
	    referencedTable: string;
	    referencedColumns: string[];
	    referencedNumbers: number[];
	
	    static createFrom(source: any = {}) {
	        return new ForeignKeyLink(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.tableOid = source["tableOid"];
	        this.schema = source["schema"];
	        this.table = source["table"];
	        this.columns = source["columns"];
	        this.columnNames = source["columnNames"];
	        this.referencedTableOid = source["referencedTableOid"];
	        this.referencedSchema = source["referencedSchema"];
	        this.referencedTable = source["referencedTable"];
	        this.referencedColumns = source["referencedColumns"];
	        this.referencedNumbers = source["referencedNumbers"];
	    }
	}
	export class FunctionInfo {
	    name: string;
	    arguments: string;
	    resultType: string;
	    language: string;
	    volatility: string;
	    returnsSet: boolean;
	
	    static createFrom(source: any = {}) {
	        return new FunctionInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.arguments = source["arguments"];
	        this.resultType = source["resultType"];
	        this.language = source["language"];
	        this.volatility = source["volatility"];
	        this.returnsSet = source["returnsSet"];
	    }
	}
	export class GetResultSchemaRequest {
	    jobId: string;
	    resultSetId: string;
	
	    static createFrom(source: any = {}) {
	        return new GetResultSchemaRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.jobId = source["jobId"];
	        this.resultSetId = source["resultSetId"];
	    }
	}
	export class GetRowsRequest {
	    jobId: string;
	    resultSetId: string;
	    start: number;
	    count: number;
	
	    static createFrom(source: any = {}) {
	        return new GetRowsRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.jobId = source["jobId"];
	        this.resultSetId = source["resultSetId"];
	        this.start = source["start"];
	        this.count = source["count"];
	    }
	}
	export class GetRowsResponse {
	    start: number;
	    rows: any[][];
	    rowKeys: string[];
	    rowCountKnown: boolean;
	    rowCount: number;
	
	    static createFrom(source: any = {}) {
	        return new GetRowsResponse(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.start = source["start"];
	        this.rows = source["rows"];
	        this.rowKeys = source["rowKeys"];
	        this.rowCountKnown = source["rowCountKnown"];
	        this.rowCount = source["rowCount"];
	    }
	}
	export class HistoryEntry {
	    id: string;
	    profileId: string;
	    profileName: string;
	    environment: string;
	    database: string;
	    sql: string;
	    startedAt: number;
	    durationMs: number;
	    status: string;
	    rowCount: number;
	    error?: string;
	
	    static createFrom(source: any = {}) {
	        return new HistoryEntry(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.profileId = source["profileId"];
	        this.profileName = source["profileName"];
	        this.environment = source["environment"];
	        this.database = source["database"];
	        this.sql = source["sql"];
	        this.startedAt = source["startedAt"];
	        this.durationMs = source["durationMs"];
	        this.status = source["status"];
	        this.rowCount = source["rowCount"];
	        this.error = source["error"];
	    }
	}
	export class HistoryQuery {
	    search: string;
	    profileId: string;
	    limit: number;
	
	    static createFrom(source: any = {}) {
	        return new HistoryQuery(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.search = source["search"];
	        this.profileId = source["profileId"];
	        this.limit = source["limit"];
	    }
	}
	export class ImportCSVRequest {
	    profileId: string;
	    database: string;
	    schema: string;
	    table: string;
	    path: string;
	    options: CSVOptions;
	    mapping: CSVColumnMapping[];
	    dryRun: boolean;
	
	    static createFrom(source: any = {}) {
	        return new ImportCSVRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.profileId = source["profileId"];
	        this.database = source["database"];
	        this.schema = source["schema"];
	        this.table = source["table"];
	        this.path = source["path"];
	        this.options = this.convertValues(source["options"], CSVOptions);
	        this.mapping = this.convertValues(source["mapping"], CSVColumnMapping);
	        this.dryRun = source["dryRun"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ImportCSVResult {
	    dryRun: boolean;
	    rows: number;
	    error?: string;
	    errorLine?: number;
	    elapsedMs: number;
	
	    static createFrom(source: any = {}) {
	        return new ImportCSVResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.dryRun = source["dryRun"];
	        this.rows = source["rows"];
	        this.error = source["error"];
	        this.errorLine = source["errorLine"];
	        this.elapsedMs = source["elapsedMs"];
	    }
	}
	export class JobError {
	    code: string;
	    message: string;
	
	    static createFrom(source: any = {}) {
	        return new JobError(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.code = source["code"];
	        this.message = source["message"];
	    }
	}
	export class ResultSetSummary {
	    resultSetId: string;
	    statementIndex: number;
	    commandTag: string;
	    rowsAffected: number;
	    rowCountKnown: boolean;
	    rowCount: number;
	    statement?: string;
	    error?: JobError;
	
	    static createFrom(source: any = {}) {
	        return new ResultSetSummary(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.resultSetId = source["resultSetId"];
	        this.statementIndex = source["statementIndex"];
	        this.commandTag = source["commandTag"];
	        this.rowsAffected = source["rowsAffected"];
	        this.rowCountKnown = source["rowCountKnown"];
	        this.rowCount = source["rowCount"];
	        this.statement = source["statement"];
	        this.error = this.convertValues(source["error"], JobError);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class JobSummary {
	    jobId: string;
	    profileId: string;
	    database: string;
	    status: string;
	    startedAt: number;
	    endedAt: number;
	    error?: JobError;
	    resultSets: ResultSetSummary[];
	    notice?: string;
	    transactionState?: string;
	    transactionSessionId?: string;
	
	    static createFrom(source: any = {}) {
	        return new JobSummary(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.jobId = source["jobId"];
	        this.profileId = source["profileId"];
	        this.database = source["database"];
	        this.status = source["status"];
	        this.startedAt = source["startedAt"];
	        this.endedAt = source["endedAt"];
	        this.error = this.convertValues(source["error"], JobError);
	        this.resultSets = this.convertValues(source["resultSets"], ResultSetSummary);
	        this.notice = source["notice"];
	        this.transactionState = source["transactionState"];
	        this.transactionSessionId = source["transactionSessionId"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class LastRunState {
	    sql: string;
	    database: string;
	    at: number;
	    status: string;
	    summary: string;
	
	    static createFrom(source: any = {}) {
	        return new LastRunState(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.sql = source["sql"];
	        this.database = source["database"];
	        this.at = source["at"];
	        this.status = source["status"];
	        this.summary = source["summary"];
	    }
	}
	export class MigrationStatement {
	    sql: string;
	    destructive: boolean;
	    review: string;
	    difference: number;
	
	    static createFrom(source: any = {}) {
	        return new MigrationStatement(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.sql = source["sql"];
	        this.destructive = source["destructive"];
	        this.review = source["review"];
	        this.difference = source["difference"];
	    }
	}
	export class ObjectDetail {
	    name: string;
	    value: string;
	
	    static createFrom(source: any = {}) {
	        return new ObjectDetail(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.value = source["value"];
	    }
	}
	export class TypeUsageInfo {
	    schema: string;
	    object: string;
	    kind: string;
	    column: string;
	    dataType: string;
	    nullable: boolean;
	    default: string;
	    comment: string;
	
	    static createFrom(source: any = {}) {
	        return new TypeUsageInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.schema = source["schema"];
	        this.object = source["object"];
	        this.kind = source["kind"];
	        this.column = source["column"];
	        this.dataType = source["dataType"];
	        this.nullable = source["nullable"];
	        this.default = source["default"];
	        this.comment = source["comment"];
	    }
	}
	export class TypeInfo {
	    category: string;
	    baseType: string;
	    inputType: string;
	    notNull: boolean;
	    default: string;
	    check: string;
	    labels: string[];
	    attributes: TableColumnInfo[];
	    elementType: string;
	    subtype: string;
	    canonical: string;
	    subtypeDiff: string;
	    usages: TypeUsageInfo[];
	
	    static createFrom(source: any = {}) {
	        return new TypeInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.category = source["category"];
	        this.baseType = source["baseType"];
	        this.inputType = source["inputType"];
	        this.notNull = source["notNull"];
	        this.default = source["default"];
	        this.check = source["check"];
	        this.labels = source["labels"];
	        this.attributes = this.convertValues(source["attributes"], TableColumnInfo);
	        this.elementType = source["elementType"];
	        this.subtype = source["subtype"];
	        this.canonical = source["canonical"];
	        this.subtypeDiff = source["subtypeDiff"];
	        this.usages = this.convertValues(source["usages"], TypeUsageInfo);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class SequenceInfo {
	    dataType: string;
	    startValue: string;
	    minValue: string;
	    maxValue: string;
	    incrementBy: string;
	    cycle: boolean;
	    cacheSize: string;
	    lastValue: string;
	
	    static createFrom(source: any = {}) {
	        return new SequenceInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.dataType = source["dataType"];
	        this.startValue = source["startValue"];
	        this.minValue = source["minValue"];
	        this.maxValue = source["maxValue"];
	        this.incrementBy = source["incrementBy"];
	        this.cycle = source["cycle"];
	        this.cacheSize = source["cacheSize"];
	        this.lastValue = source["lastValue"];
	    }
	}
	export class TableEditabilityInfo {
	    editable: boolean;
	    strategy: string;
	    reason: string;
	    keyColumns: string[];
	
	    static createFrom(source: any = {}) {
	        return new TableEditabilityInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.editable = source["editable"];
	        this.strategy = source["strategy"];
	        this.reason = source["reason"];
	        this.keyColumns = source["keyColumns"];
	    }
	}
	export class TableReferenceInfo {
	    name: string;
	    schema: string;
	    table: string;
	    columns: string[];
	    referencedColumns: string[];
	    updateAction: string;
	    deleteAction: string;
	    matchType: string;
	    deferrable: boolean;
	    initiallyDeferred: boolean;
	    definition: string;
	
	    static createFrom(source: any = {}) {
	        return new TableReferenceInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.schema = source["schema"];
	        this.table = source["table"];
	        this.columns = source["columns"];
	        this.referencedColumns = source["referencedColumns"];
	        this.updateAction = source["updateAction"];
	        this.deleteAction = source["deleteAction"];
	        this.matchType = source["matchType"];
	        this.deferrable = source["deferrable"];
	        this.initiallyDeferred = source["initiallyDeferred"];
	        this.definition = source["definition"];
	    }
	}
	export class TableForeignKeyInfo {
	    name: string;
	    columns: string[];
	    referencedSchema: string;
	    referencedTable: string;
	    referencedColumns: string[];
	    updateAction: string;
	    deleteAction: string;
	    matchType: string;
	    deferrable: boolean;
	    initiallyDeferred: boolean;
	    definition: string;
	
	    static createFrom(source: any = {}) {
	        return new TableForeignKeyInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.columns = source["columns"];
	        this.referencedSchema = source["referencedSchema"];
	        this.referencedTable = source["referencedTable"];
	        this.referencedColumns = source["referencedColumns"];
	        this.updateAction = source["updateAction"];
	        this.deleteAction = source["deleteAction"];
	        this.matchType = source["matchType"];
	        this.deferrable = source["deferrable"];
	        this.initiallyDeferred = source["initiallyDeferred"];
	        this.definition = source["definition"];
	    }
	}
	export class TableIndexInfo {
	    name: string;
	    columns: string[];
	    primary: boolean;
	    unique: boolean;
	    partial: boolean;
	    hasExpression: boolean;
	    valid: boolean;
	    definition: string;
	
	    static createFrom(source: any = {}) {
	        return new TableIndexInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.columns = source["columns"];
	        this.primary = source["primary"];
	        this.unique = source["unique"];
	        this.partial = source["partial"];
	        this.hasExpression = source["hasExpression"];
	        this.valid = source["valid"];
	        this.definition = source["definition"];
	    }
	}
	export class TableColumnInfo {
	    name: string;
	    position: number;
	    dataType: string;
	    typeSchema: string;
	    typeName: string;
	    nullable: boolean;
	    default: string;
	    comment: string;
	    identity: string;
	    generated: string;
	    primaryKey: boolean;
	
	    static createFrom(source: any = {}) {
	        return new TableColumnInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.position = source["position"];
	        this.dataType = source["dataType"];
	        this.typeSchema = source["typeSchema"];
	        this.typeName = source["typeName"];
	        this.nullable = source["nullable"];
	        this.default = source["default"];
	        this.comment = source["comment"];
	        this.identity = source["identity"];
	        this.generated = source["generated"];
	        this.primaryKey = source["primaryKey"];
	    }
	}
	export class ObjectInfo {
	    database: string;
	    schema: string;
	    name: string;
	    kind: string;
	    ddl: string;
	    details: ObjectDetail[];
	    columns: TableColumnInfo[];
	    indexes: TableIndexInfo[];
	    foreignKeys: TableForeignKeyInfo[];
	    referencedBy: TableReferenceInfo[];
	    editability: TableEditabilityInfo;
	    sequence: SequenceInfo;
	    functions: FunctionInfo[];
	    type: TypeInfo;
	
	    static createFrom(source: any = {}) {
	        return new ObjectInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.database = source["database"];
	        this.schema = source["schema"];
	        this.name = source["name"];
	        this.kind = source["kind"];
	        this.ddl = source["ddl"];
	        this.details = this.convertValues(source["details"], ObjectDetail);
	        this.columns = this.convertValues(source["columns"], TableColumnInfo);
	        this.indexes = this.convertValues(source["indexes"], TableIndexInfo);
	        this.foreignKeys = this.convertValues(source["foreignKeys"], TableForeignKeyInfo);
	        this.referencedBy = this.convertValues(source["referencedBy"], TableReferenceInfo);
	        this.editability = this.convertValues(source["editability"], TableEditabilityInfo);
	        this.sequence = this.convertValues(source["sequence"], SequenceInfo);
	        this.functions = this.convertValues(source["functions"], FunctionInfo);
	        this.type = this.convertValues(source["type"], TypeInfo);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	
	export class StatementCheck {
	    index: number;
	    text: string;
	    kind: string;
	    write: boolean;
	    risky: boolean;
	    reason?: string;
	    dryRun?: DryRunResult;
	
	    static createFrom(source: any = {}) {
	        return new StatementCheck(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.index = source["index"];
	        this.text = source["text"];
	        this.kind = source["kind"];
	        this.write = source["write"];
	        this.risky = source["risky"];
	        this.reason = source["reason"];
	        this.dryRun = this.convertValues(source["dryRun"], DryRunResult);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class RunCheck {
	    environment: string;
	    readOnly: boolean;
	    blockedByReadOnly: boolean;
	    requiresConfirmation: boolean;
	    statements: StatementCheck[];
	
	    static createFrom(source: any = {}) {
	        return new RunCheck(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.environment = source["environment"];
	        this.readOnly = source["readOnly"];
	        this.blockedByReadOnly = source["blockedByReadOnly"];
	        this.requiresConfirmation = source["requiresConfirmation"];
	        this.statements = this.convertValues(source["statements"], StatementCheck);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class StatementRange {
	    startOffset: number;
	    endOffset: number;
	    text: string;
	
	    static createFrom(source: any = {}) {
	        return new StatementRange(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.startOffset = source["startOffset"];
	        this.endOffset = source["endOffset"];
	        this.text = source["text"];
	    }
	}
	export class RunQueryRequest {
	    profileId: string;
	    database: string;
	    sql: string;
	    statements: StatementRange[];
	    mode: string;
	    limit?: number;
	    readOnly: boolean;
	    continueOnError: boolean;
	    rollBack: boolean;
	    manualCommit: boolean;
	    transactionSessionId: string;
	
	    static createFrom(source: any = {}) {
	        return new RunQueryRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.profileId = source["profileId"];
	        this.database = source["database"];
	        this.sql = source["sql"];
	        this.statements = this.convertValues(source["statements"], StatementRange);
	        this.mode = source["mode"];
	        this.limit = source["limit"];
	        this.readOnly = source["readOnly"];
	        this.continueOnError = source["continueOnError"];
	        this.rollBack = source["rollBack"];
	        this.manualCommit = source["manualCommit"];
	        this.transactionSessionId = source["transactionSessionId"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class RunQueryResponse {
	    jobId: string;
	    sessionId: string;
	    backendPid: number;
	
	    static createFrom(source: any = {}) {
	        return new RunQueryResponse(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.jobId = source["jobId"];
	        this.sessionId = source["sessionId"];
	        this.backendPid = source["backendPid"];
	    }
	}
	
	
	export class SaveScriptRequest {
	    path: string;
	    title: string;
	    sql: string;
	    profileId: string;
	    database: string;
	    chooseLocation: boolean;
	    defaultFilename: string;
	
	    static createFrom(source: any = {}) {
	        return new SaveScriptRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.title = source["title"];
	        this.sql = source["sql"];
	        this.profileId = source["profileId"];
	        this.database = source["database"];
	        this.chooseLocation = source["chooseLocation"];
	        this.defaultFilename = source["defaultFilename"];
	    }
	}
	export class SaveScriptResponse {
	    path: string;
	    title: string;
	
	    static createFrom(source: any = {}) {
	        return new SaveScriptResponse(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.title = source["title"];
	    }
	}
	export class SchemaDiffRequest {
	    sourceProfileId: string;
	    sourceDatabase: string;
	    targetProfileId: string;
	    targetDatabase: string;
	
	    static createFrom(source: any = {}) {
	        return new SchemaDiffRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.sourceProfileId = source["sourceProfileId"];
	        this.sourceDatabase = source["sourceDatabase"];
	        this.targetProfileId = source["targetProfileId"];
	        this.targetDatabase = source["targetDatabase"];
	    }
	}
	export class SchemaDifference {
	    kind: string;
	    objectType: string;
	    schema: string;
	    table: string;
	    name: string;
	    oldName?: string;
	    details: string[];
	    source: string;
	    target: string;
	
	    static createFrom(source: any = {}) {
	        return new SchemaDifference(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.kind = source["kind"];
	        this.objectType = source["objectType"];
	        this.schema = source["schema"];
	        this.table = source["table"];
	        this.name = source["name"];
	        this.oldName = source["oldName"];
	        this.details = source["details"];
	        this.source = source["source"];
	        this.target = source["target"];
	    }
	}
	export class SchemaDiffResult {
	    differences: SchemaDifference[];
	    statements: MigrationStatement[];
	    sourceVersion: string;
	    targetVersion: string;
	    notCompared: string[];
	
	    static createFrom(source: any = {}) {
	        return new SchemaDiffResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.differences = this.convertValues(source["differences"], SchemaDifference);
	        this.statements = this.convertValues(source["statements"], MigrationStatement);
	        this.sourceVersion = source["sourceVersion"];
	        this.targetVersion = source["targetVersion"];
	        this.notCompared = source["notCompared"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class ScriptTabState {
	    id: string;
	    title: string;
	    path: string;
	    sql: string;
	    savedSql: string;
	    profileId: string;
	    database: string;
	    viewState?: string;
	    lastRun?: LastRunState;
	
	    static createFrom(source: any = {}) {
	        return new ScriptTabState(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.title = source["title"];
	        this.path = source["path"];
	        this.sql = source["sql"];
	        this.savedSql = source["savedSql"];
	        this.profileId = source["profileId"];
	        this.database = source["database"];
	        this.viewState = source["viewState"];
	        this.lastRun = this.convertValues(source["lastRun"], LastRunState);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class WorkspaceSchemaDiffTab {
	    sourceProfileId: string;
	    sourceDatabase: string;
	    targetProfileId: string;
	    targetDatabase: string;
	
	    static createFrom(source: any = {}) {
	        return new WorkspaceSchemaDiffTab(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.sourceProfileId = source["sourceProfileId"];
	        this.sourceDatabase = source["sourceDatabase"];
	        this.targetProfileId = source["targetProfileId"];
	        this.targetDatabase = source["targetDatabase"];
	    }
	}
	export class WorkspaceActivityTab {
	    profileId: string;
	    database: string;
	
	    static createFrom(source: any = {}) {
	        return new WorkspaceActivityTab(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.profileId = source["profileId"];
	        this.database = source["database"];
	    }
	}
	export class WorkspaceObjectTab {
	    profileId: string;
	    database: string;
	    schema: string;
	    name: string;
	    kind: string;
	    section: string;
	    dataFilter?: string;
	
	    static createFrom(source: any = {}) {
	        return new WorkspaceObjectTab(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.profileId = source["profileId"];
	        this.database = source["database"];
	        this.schema = source["schema"];
	        this.name = source["name"];
	        this.kind = source["kind"];
	        this.section = source["section"];
	        this.dataFilter = source["dataFilter"];
	    }
	}
	export class ScriptWorkspace {
	    tabs: ScriptTabState[];
	    activeTabId: string;
	    objectTabs?: WorkspaceObjectTab[];
	    activityTabs?: WorkspaceActivityTab[];
	    schemaDiffTabs?: WorkspaceSchemaDiffTab[];
	    activeWorkspaceTabId?: string;
	
	    static createFrom(source: any = {}) {
	        return new ScriptWorkspace(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.tabs = this.convertValues(source["tabs"], ScriptTabState);
	        this.activeTabId = source["activeTabId"];
	        this.objectTabs = this.convertValues(source["objectTabs"], WorkspaceObjectTab);
	        this.activityTabs = this.convertValues(source["activityTabs"], WorkspaceActivityTab);
	        this.schemaDiffTabs = this.convertValues(source["schemaDiffTabs"], WorkspaceSchemaDiffTab);
	        this.activeWorkspaceTabId = source["activeWorkspaceTabId"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class ServerInfo {
	    version: string;
	    user: string;
	
	    static createFrom(source: any = {}) {
	        return new ServerInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.version = source["version"];
	        this.user = source["user"];
	    }
	}
	export class Snippet {
	    id: string;
	    name: string;
	    description: string;
	    tags: string[];
	    sql: string;
	    createdAt: number;
	    updatedAt: number;
	
	    static createFrom(source: any = {}) {
	        return new Snippet(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.description = source["description"];
	        this.tags = source["tags"];
	        this.sql = source["sql"];
	        this.createdAt = source["createdAt"];
	        this.updatedAt = source["updatedAt"];
	    }
	}
	
	
	
	
	
	
	export class TableInfo {
	    database: string;
	    schema: string;
	    name: string;
	    kind: string;
	    ddl: string;
	    columns: TableColumnInfo[];
	    indexes: TableIndexInfo[];
	    foreignKeys: TableForeignKeyInfo[];
	    referencedBy: TableReferenceInfo[];
	    editability: TableEditabilityInfo;
	
	    static createFrom(source: any = {}) {
	        return new TableInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.database = source["database"];
	        this.schema = source["schema"];
	        this.name = source["name"];
	        this.kind = source["kind"];
	        this.ddl = source["ddl"];
	        this.columns = this.convertValues(source["columns"], TableColumnInfo);
	        this.indexes = this.convertValues(source["indexes"], TableIndexInfo);
	        this.foreignKeys = this.convertValues(source["foreignKeys"], TableForeignKeyInfo);
	        this.referencedBy = this.convertValues(source["referencedBy"], TableReferenceInfo);
	        this.editability = this.convertValues(source["editability"], TableEditabilityInfo);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	
	
	
	

}

