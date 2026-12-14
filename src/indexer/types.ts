/**
 * Core type definitions shared across the indexer, index, cache, and handler modules.
 *
 * These types model the Magento 2 dependency injection configuration as found in di.xml files.
 * Magento's Object Manager uses di.xml to wire up class preferences, plugins (interceptors),
 * constructor arguments, and virtual types. Each of these creates a "reference" linking a
 * PHP fully-qualified class name (FQCN) to a specific location in a di.xml file.
 */

/**
 * Identifies which kind of di.xml element a reference comes from.
 *
 * Example di.xml entries and their corresponding kinds:
 *   <preference for="InterfaceFqcn" type="ImplFqcn" />
 *     -> 'preference-for' (the interface) and 'preference-type' (the implementation)
 *   <type name="ClassName">
 *     -> 'type-name'
 *   <plugin name="..." type="PluginClass" />
 *     -> 'plugin-type'
 *   <argument xsi:type="object">ClassName</argument>
 *     -> 'argument-object'
 *   <virtualType name="VTypeName" type="ParentClass">
 *     -> 'virtualtype-name' and 'virtualtype-type'
 */
export type ReferenceKind =
  | 'preference-for'
  | 'preference-type'
  | 'type-name'
  | 'plugin-type'
  | 'argument-object'
  | 'argument-string'
  | 'virtualtype-name'
  | 'virtualtype-type';

/**
 * A single reference to a PHP class found in a di.xml file.
 * Stores enough information to navigate to the exact position in the XML
 * and to determine config merging priority.
 */
export interface DiReference {
  /** Normalized PHP FQCN (no leading backslash, trimmed). */
  fqcn: string;
  /** Which di.xml element this reference comes from. */
  kind: ReferenceKind;
  /** Absolute filesystem path to the di.xml file containing this reference. */
  file: string;
  /** 0-based line number within the di.xml file. */
  line: number;
  /** 0-based column where the FQCN string starts (inside the attribute quotes or text content). */
  column: number;
  /** 0-based column where the FQCN string ends. */
  endColumn: number;
  /** DI scope area: 'global', 'frontend', 'adminhtml', etc. Derived from the file path. */
  area: string;
  /** Magento module name in Vendor_Module format (e.g., 'Magento_Store'). */
  module: string;
  /**
   * Position of this module in app/etc/config.php. Higher number = loaded later = higher priority.
   * Used for config merging: when multiple modules declare the same preference, the last one wins.
   */
  moduleOrder: number;
  /**
   * For preferences only: links the 'for' and 'type' sides together.
   * On a preference-for ref, this is the implementation FQCN (the type= value).
   * On a preference-type ref, this is the interface FQCN (the for= value).
   */
  pairedFqcn?: string;
  /**
   * For plugin-type refs: the FQCN of the parent <type> or <virtualType> element
   * this plugin is nested in. Set during SAX parsing from proper nesting context.
   */
  parentTypeFqcn?: string;
  /**
   * For plugin-type refs: the plugin name attribute (e.g., <plugin name="my_plugin">).
   * Used by semantic validation to detect duplicate plugin names.
   */
  pluginName?: string;
}

/**
 * A virtualType declaration parsed from di.xml.
 *
 * VirtualTypes are Magento's mechanism for creating named DI configurations without a real PHP class.
 * They inherit from a parent class (the `type` attribute) and can override constructor arguments.
 * Example: <virtualType name="MyVType" type="Magento\Framework\Logger">
 */
export interface VirtualTypeDecl {
  /** The virtualType name — can be a short alias or a FQCN-like string. */
  name: string;
  /** The PHP class this virtualType extends (the type= attribute). */
  parentType: string;
  /** Absolute path to the di.xml file. */
  file: string;
  /** 0-based line of the declaration. */
  line: number;
  /** 0-based column of the name attribute value. */
  column: number;
  /** DI scope area. */
  area: string;
  /** Magento module name. */
  module: string;
  /** Module load order from config.php, for config merging priority. */
  moduleOrder: number;
}

/**
 * Metadata about an active Magento module, as listed in app/etc/config.php.
 */
export interface ModuleInfo {
  /** Module name in Vendor_Module format (e.g., 'Magento_Catalog'). */
  name: string;
  /** Absolute filesystem path to the module root directory. */
  path: string;
  /** 0-based position in config.php — determines DI config merge priority (last wins). */
  order: number;
}

/**
 * A single PSR-4 autoload mapping: namespace prefix to filesystem directory.
 * Used to resolve a PHP FQCN to its source file on disk.
 */
export interface Psr4Entry {
  /** Namespace prefix ending with backslash (e.g., 'Magento\\Store\\'). */
  prefix: string;
  /** Absolute filesystem path to the directory mapped to this prefix. */
  path: string;
}

/**
 * Ordered list of PSR-4 entries, sorted by prefix length descending.
 * Longest-prefix-first ordering ensures correct matching when namespaces overlap.
 */
export type Psr4Map = Psr4Entry[];

// ---- Events.xml types ----

/**
 * A reference to an event name in events.xml.
 * Example: <event name="catalog_product_save_after">
 */
export interface EventReference {
  /** The event name string. */
  eventName: string;
  /** Absolute path to the events.xml file. */
  file: string;
  /** 0-based line of the event name attribute value. */
  line: number;
  /** 0-based column where the event name starts. */
  column: number;
  /** 0-based column where the event name ends. */
  endColumn: number;
  /** DI scope area. */
  area: string;
  /** Magento module name. */
  module: string;
}

/**
 * A reference to an observer class in events.xml.
 * Example: <observer name="my_observer" instance="Vendor\Module\Observer\MyObserver" />
 */
export interface ObserverReference {
  /** The observer PHP class FQCN (from the instance attribute). */
  fqcn: string;
  /** The event name this observer is registered for. */
  eventName: string;
  /** The observer name attribute. */
  observerName: string;
  /** Absolute path to the events.xml file. */
  file: string;
  /** 0-based line of the instance attribute value. */
  line: number;
  /** 0-based column where the FQCN starts. */
  column: number;
  /** 0-based column where the FQCN ends. */
  endColumn: number;
  /** DI scope area. */
  area: string;
  /** Magento module name. */
  module: string;
}

// ---- Layout XML types ----

export type LayoutReferenceKind =
  | 'block-class'           // <block class="Magento\Catalog\Block\Product\View">
  | 'block-name'            // <block name="product.info.main">
  | 'block-template'        // <block template="Magento_Catalog::product/view.phtml">
  | 'refblock-template'     // <referenceBlock template="...">
  | 'argument-object'       // <argument xsi:type="object">ClassName</argument>
  | 'update-handle'         // <update handle="checkout_cart_index"/>
  | 'container-name'        // <container name="content">
  | 'reference-block'       // <referenceBlock name="product.info">
  | 'reference-container'   // <referenceContainer name="content">
  | 'before-after'          // before="other.block" or after="other.block" on block/container/move
  | 'block-alias'           // as="alias" on block/container/move (scoped alias for parent element)
  | 'move-element'          // <move element="block.name" ...>
  | 'move-destination';     // <move destination="container.name" ...>

/**
 * A reference found in a layout or page_layout XML file.
 * Can be a block PHP class, a template identifier, a block/container name,
 * a reference to a block/container, or an object argument.
 */
export interface LayoutReference {
  kind: LayoutReferenceKind;
  /** The raw value from the XML: FQCN, template identifier, or block/container name. */
  value: string;
  /**
   * For templates: the fully resolved identifier (Module_Name::path).
   * If the original was a short path (no :: prefix), this is resolved using
   * the parent block's class attribute via Magento's extractModuleName convention.
   */
  resolvedTemplateId?: string;
  /** For block-name refs: the block's PHP class FQCN, if a class attribute was present. */
  blockClass?: string;
  /** For container-name refs: the label attribute value, if present. */
  containerLabel?: string;
  /** Absolute path to the layout XML file. */
  file: string;
  /** 0-based line. */
  line: number;
  /** 0-based column where the value starts. */
  column: number;
  /** 0-based column where the value ends. */
  endColumn: number;
}

// ---- system.xml types ----

/**
 * Identifies which kind of system.xml element a reference comes from.
 *
 * Example system.xml entries and their corresponding kinds:
 *   <section id="payment">           -> 'section-id'
 *   <group id="account">             -> 'group-id'
 *   <field id="active">              -> 'field-id'
 *   <source_model>FQCN</source_model>   -> 'source-model'
 *   <backend_model>FQCN</backend_model> -> 'backend-model'
 *   <frontend_model>FQCN</frontend_model> -> 'frontend-model'
 */
export type SystemConfigReferenceKind =
  | 'section-id'
  | 'group-id'
  | 'field-id'
  | 'source-model'
  | 'backend-model'
  | 'frontend-model'
  | 'section-resource'
  | 'depends-field';

/**
 * A reference found in a system.xml file (or an included partial).
 *
 * system.xml defines the Magento admin configuration structure as a hierarchy:
 *   <section id="X"> / <group id="Y"> / <field id="Z">
 * The config path is formed by joining IDs: "X/Y/Z".
 * Groups can nest arbitrarily deep, producing paths with 4+ segments.
 */
export interface SystemConfigReference {
  /** Which system.xml element this reference comes from. */
  kind: SystemConfigReferenceKind;
  /**
   * Full config path up to this element's level.
   * For field-id: "section/group/field". For group-id: "section/group".
   * For source/backend/frontend-model: the parent field's config path.
   */
  configPath: string;
  /** For source-model/backend-model/frontend-model: the PHP FQCN. */
  fqcn?: string;
  /** For section-resource: the ACL resource ID (e.g., "Magento_Newsletter::newsletter"). */
  aclResourceId?: string;
  /** Label from the <label> child element, if present. */
  label?: string;
  /** Absolute filesystem path to the system.xml (or include partial) file. */
  file: string;
  /** 0-based line number. */
  line: number;
  /** 0-based column where the value starts. */
  column: number;
  /** 0-based column where the value ends. */
  endColumn: number;
  /** Magento module name in Vendor_Module format. */
  module: string;
}

// ---- webapi.xml types ----

/**
 * Identifies which kind of webapi.xml element a reference comes from.
 *
 * Example webapi.xml entries and their corresponding kinds:
 *   <service class="Magento\Customer\Api\CustomerRepositoryInterface" method="getById"/>
 *     -> 'service-class' (the PHP interface) and 'service-method' (the method name)
 *   <resource ref="Magento_Customer::manage"/>
 *     -> 'resource-ref' (the ACL resource identifier)
 */
export type WebapiReferenceKind = 'service-class' | 'service-method' | 'resource-ref';

/**
 * A reference found in a webapi.xml file.
 *
 * webapi.xml maps REST API endpoints to PHP service interface methods:
 *   <route url="/V1/customers/:customerId" method="GET">
 *     <service class="Magento\Customer\Api\CustomerRepositoryInterface" method="getById"/>
 *     <resources><resource ref="Magento_Customer::manage"/></resources>
 *   </route>
 */
export interface WebapiReference {
  /** Which webapi.xml element this reference comes from. */
  kind: WebapiReferenceKind;
  /** service-class: the FQCN. service-method: the method name. resource-ref: the ACL resource ID. */
  value: string;
  /** For service-class and service-method: the PHP service class FQCN. */
  fqcn?: string;
  /** For service-method: the method name. */
  methodName?: string;
  /** Route URL (e.g., "/V1/customers/:customerId"). */
  routeUrl: string;
  /** HTTP method: GET, POST, PUT, DELETE. */
  httpMethod: string;
  /** Absolute filesystem path to the webapi.xml file. */
  file: string;
  /** 0-based line number. */
  line: number;
  /** 0-based column where the value starts. */
  column: number;
  /** 0-based column where the value ends. */
  endColumn: number;
  /** Magento module name in Vendor_Module format. */
  module: string;
}

// ---- crontab.xml types ----

/**
 * Identifies which attribute of a crontab.xml <job> a reference comes from.
 *
 *   <job name="sales_clean_quotes" instance="Magento\Sales\Cron\CleanExpiredQuotes" method="execute">
 *     -> 'job-instance' (the PHP class) and 'job-method' (the method name)
 */
export type CrontabReferenceKind = 'job-instance' | 'job-method';

/**
 * A reference found in a crontab.xml file.
 *
 * crontab.xml schedules PHP methods as cron jobs, grouped by cron group:
 *   <group id="default">
 *     <job name="sales_clean_quotes" instance="Magento\Sales\Cron\CleanExpiredQuotes" method="execute">
 *       <schedule>0 0 * * *</schedule>
 *     </job>
 *   </group>
 */
export interface CrontabReference {
  /** Which <job> attribute this reference comes from. */
  kind: CrontabReferenceKind;
  /** job-instance: the FQCN. job-method: the method name. */
  value: string;
  /** The PHP class FQCN of the job. */
  fqcn: string;
  /** For job-method: the method name. */
  methodName?: string;
  /** The job's name attribute. */
  jobName: string;
  /** The id of the enclosing <group>. */
  groupId: string;
  /** Absolute filesystem path to the crontab.xml file. */
  file: string;
  /** 0-based line number. */
  line: number;
  /** 0-based column where the value starts. */
  column: number;
  /** 0-based column where the value ends. */
  endColumn: number;
  /** Magento module name in Vendor_Module format. */
  module: string;
}

// ---- menu.xml types ----

/**
 * A reference found in a menu.xml file.
 *
 * menu.xml defines the Magento admin sidebar menu hierarchy:
 *   <config><menu>
 *     <add id="Magento_Customer::customer_manage" title="All Customers"
 *          resource="Magento_Customer::manage" action="customer/index/"
 *          parent="Magento_Customer::customer" sortOrder="10"/>
 *   </menu></config>
 *
 * The `resource` attribute is an ACL resource ID that controls menu visibility.
 */
export interface MenuReference {
  /** The ACL resource ID from the resource="..." attribute. */
  value: string;
  /** The menu item id attribute (e.g., "Magento_Customer::customer_manage"). */
  menuItemId: string;
  /** The menu item title attribute. */
  menuItemTitle: string;
  /** Absolute filesystem path to the menu.xml file. */
  file: string;
  /** 0-based line number of the resource attribute value. */
  line: number;
  /** 0-based column where the resource value starts. */
  column: number;
  /** 0-based column where the resource value ends. */
  endColumn: number;
  /** Magento module name in Vendor_Module format. */
  module: string;
}

// ---- routes.xml types ----

/**
 * Identifies which kind of routes.xml element a reference comes from.
 *
 * Example routes.xml entries and their corresponding kinds:
 *   <router id="standard">
 *     <route id="catalog" frontName="catalog">    -> 'route-id' and 'route-frontname'
 *       <module name="Magento_Catalog"/>           -> 'route-module'
 *     </route>
 *   </router>
 */
export type RoutesReferenceKind = 'route-frontname' | 'route-module' | 'route-id';

/**
 * A reference found in a routes.xml file.
 *
 * routes.xml maps URL frontNames to modules:
 *   <config>
 *     <router id="standard">
 *       <route id="catalog" frontName="catalog">
 *         <module name="Magento_Catalog"/>
 *       </route>
 *     </router>
 *   </config>
 *
 * URLs follow the pattern {frontName}/{controller}/{action}, where the controller
 * segment uses underscores for subdirectory nesting (e.g., billing_agreement/view
 * maps to Controller/Billing/Agreement/View.php).
 */
export interface RoutesReference {
  /** Which routes.xml element this reference comes from. */
  kind: RoutesReferenceKind;
  /** The attribute value: frontName string, module name, or route id. */
  value: string;
  /** Router type: 'standard', 'admin', 'default', etc. */
  routerType: string;
  /** The route's frontName (present on all refs for context). */
  frontName: string;
  /** The route's id attribute (present on all refs for context). */
  routeId: string;
  /** For route-module: the before attribute, if present. */
  before?: string;
  /** For route-module: the after attribute, if present. */
  after?: string;
  /** Area derived from file path: 'frontend', 'adminhtml', or 'global'. */
  area: string;
  /** Absolute filesystem path to the routes.xml file. */
  file: string;
  /** 0-based line number. */
  line: number;
  /** 0-based column where the value starts. */
  column: number;
  /** 0-based column where the value ends. */
  endColumn: number;
  /** Magento module name in Vendor_Module format. */
  module: string;
}

// ---- UI component ACL types ----

/**
 * An ACL resource reference found in a UI component XML file.
 *
 * UI component listing/form files contain `<aclResource>` text elements
 * that control access to admin data grids and forms:
 *   <dataSource name="customer_listing_data_source">
 *     <aclResource>Magento_Customer::manage</aclResource>
 *   </dataSource>
 */
export interface UiComponentAclReference {
  /** The ACL resource ID from the <aclResource> text content. */
  value: string;
  /** Absolute filesystem path to the UI component XML file. */
  file: string;
  /** 0-based line number of the resource text content. */
  line: number;
  /** 0-based column where the resource value starts. */
  column: number;
  /** 0-based column where the resource value ends. */
  endColumn: number;
  /** Magento module name in Vendor_Module format. */
  module: string;
}

// ---- acl.xml types ----

/**
 * A resource definition found in an acl.xml file.
 *
 * acl.xml defines a hierarchical tree of ACL (access control) resources:
 *   <config><acl><resources>
 *     <resource id="Magento_Backend::admin" title="...">
 *       <resource id="Magento_Customer::customer" title="Customer">
 *         <resource id="Magento_Customer::manage" title="All Customers"/>
 *       </resource>
 *     </resource>
 *   </resources></acl></config>
 *
 * These resource IDs are referenced from webapi.xml (<resource ref="..."/>),
 * menu.xml (resource="..."), system.xml (<resource>...</resource>), and
 * PHP controllers (const ADMIN_RESOURCE = '...').
 */
export interface AclResource {
  /** The resource ID (e.g., "Magento_Customer::manage"). */
  id: string;
  /** Human-readable title from the title attribute. */
  title: string;
  /** Parent resource ID, or undefined for top-level resources. */
  parentId?: string;
  /** Full hierarchy path from root to this resource (array of resource IDs). */
  hierarchyPath: string[];
  /** sortOrder attribute value, if present. */
  sortOrder?: number;
  /** Absolute filesystem path to the acl.xml file. */
  file: string;
  /** 0-based line number of the id attribute value. */
  line: number;
  /** 0-based column where the id value starts. */
  column: number;
  /** 0-based column where the id value ends. */
  endColumn: number;
  /** Magento module name in Vendor_Module format. */
  module: string;
}

// ---- db_schema.xml types ----

/**
 * Identifies which kind of db_schema.xml element a reference comes from.
 *
 * Example db_schema.xml entries and their corresponding kinds:
 *   <table name="review">                          -> 'table-name'
 *   <column xsi:type="bigint" name="review_id">    -> 'column-name'
 *   <constraint xsi:type="foreign"
 *     referenceTable="review_entity"                -> 'fk-ref-table'
 *     referenceColumn="entity_id"/>                 -> 'fk-ref-column'
 */
export type DbSchemaReferenceKind =
  | 'table-name'      // <table name="...">
  | 'column-name'     // <column name="..."> (direct child of <table>, not inside constraint/index)
  | 'fk-ref-table'    // referenceTable="..." on a foreign key constraint
  | 'fk-ref-column';  // referenceColumn="..." on a foreign key constraint

/**
 * A reference found in a db_schema.xml file.
 *
 * db_schema.xml defines database table schemas declaratively:
 *   <schema>
 *     <table name="review" resource="default" engine="innodb" comment="Review base info">
 *       <column xsi:type="bigint" name="review_id" identity="true" comment="Review ID"/>
 *       <constraint xsi:type="foreign" referenceId="FK_REVIEW_ENTITY"
 *                   table="review" column="entity_id"
 *                   referenceTable="review_entity" referenceColumn="entity_id" onDelete="CASCADE"/>
 *     </table>
 *   </schema>
 *
 * Multiple modules can contribute columns, constraints, and indexes to the same table.
 */
export interface DbSchemaReference {
  /** Which db_schema.xml element this reference comes from. */
  kind: DbSchemaReferenceKind;
  /** The attribute value: table name, column name, or FK reference target. */
  value: string;
  /** The parent table name (present on all refs for context). */
  tableName: string;

  // ---- Column metadata (on column-name refs) ----

  /** Column data type from xsi:type (e.g., "bigint", "varchar", "decimal"). */
  columnType?: string;
  /** Column length attribute (for varchar, etc.). */
  columnLength?: string;
  /** Column nullable attribute ("true" or "false"). */
  columnNullable?: string;
  /** Column identity attribute — auto-increment ("true" or "false"). */
  columnIdentity?: string;
  /** Column default value. */
  columnDefault?: string;
  /** Column comment attribute. */
  columnComment?: string;
  /** Column unsigned attribute ("true" or "false"). */
  columnUnsigned?: string;
  /** Column precision attribute (for decimal/float). */
  columnPrecision?: string;
  /** Column scale attribute (for decimal). */
  columnScale?: string;

  // ---- Table metadata (on table-name refs) ----

  /** Table comment attribute. */
  tableComment?: string;
  /** Table resource attribute (DB connection, e.g., "default", "sales"). */
  tableResource?: string;
  /** Table engine attribute (e.g., "innodb"). */
  tableEngine?: string;

  // ---- FK metadata (on fk-ref-table and fk-ref-column refs) ----

  /** The referenceId of the parent foreign key constraint. */
  fkReferenceId?: string;
  /** The local table name (from the `table` attribute on the FK constraint). */
  fkTable?: string;
  /** The local column name (from the `column` attribute on the FK constraint). */
  fkColumn?: string;
  /** The referenced table name (from `referenceTable`). */
  fkRefTable?: string;
  /** The referenced column name (from `referenceColumn`). */
  fkRefColumn?: string;
  /** The onDelete action (e.g., "CASCADE", "SET NULL", "NO ACTION"). */
  fkOnDelete?: string;

  // ---- Common flags ----

  /** Whether disabled="true" is set on this element. */
  disabled?: boolean;

  // ---- Position ----

  /** Absolute filesystem path to the db_schema.xml file. */
  file: string;
  /** 0-based line number. */
  line: number;
  /** 0-based column where the value starts. */
  column: number;
  /** 0-based column where the value ends. */
  endColumn: number;
  /** Magento module name in Vendor_Module format. */
  module: string;
}
