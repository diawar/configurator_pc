--
-- PostgreSQL database dump
--

\restrict wALpcexYPhMms8cfhPCdoBFJnT1FXj8zfOqurxShnHu8zyBn9KYu7IuAu8VjVCc

-- Dumped from database version 17.11
-- Dumped by pg_dump version 17.11

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: admin_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.admin_sessions (
    token_hash character varying(64) NOT NULL,
    user_id integer NOT NULL,
    password_fingerprint character varying(64) NOT NULL,
    expires_at integer NOT NULL,
    mfa_verified boolean DEFAULT false NOT NULL
);


--
-- Name: ai_explanation_receipts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_explanation_receipts (
    organization_id integer NOT NULL,
    request_id character varying(64) NOT NULL,
    payload_hash character varying(64) NOT NULL,
    status character varying(20) NOT NULL,
    started_at integer NOT NULL,
    result jsonb,
    error_code character varying(40)
);


--
-- Name: ai_provider_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_provider_settings (
    provider character varying(40) NOT NULL,
    encrypted_api_key character varying(4000) NOT NULL,
    model_id character varying(120) NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    organization_id integer DEFAULT 1 NOT NULL
);


--
-- Name: ai_request_leases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_request_leases (
    id character varying(64) NOT NULL,
    organization_id integer NOT NULL,
    expires_at integer NOT NULL,
    interactive boolean DEFAULT false NOT NULL
);


--
-- Name: ai_request_queue; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_request_queue (
    id integer NOT NULL,
    organization_id integer NOT NULL,
    expires_at integer NOT NULL,
    interactive boolean DEFAULT false NOT NULL
);


--
-- Name: ai_request_queue_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ai_request_queue_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ai_request_queue_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ai_request_queue_id_seq OWNED BY public.ai_request_queue.id;


--
-- Name: ai_usage_budgets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_usage_budgets (
    organization_id integer NOT NULL,
    minute integer NOT NULL,
    minute_count integer NOT NULL,
    day integer NOT NULL,
    day_count integer NOT NULL
);


--
-- Name: alembic_version; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.alembic_version (
    version_num character varying(32) NOT NULL
);


--
-- Name: attributes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.attributes (
    id integer NOT NULL,
    code character varying(160) NOT NULL,
    label character varying(300) NOT NULL,
    value_type character varying(40) NOT NULL,
    unit character varying(80),
    normalization jsonb,
    organization_id integer DEFAULT 1 NOT NULL
);


--
-- Name: attributes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.attributes_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: attributes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.attributes_id_seq OWNED BY public.attributes.id;


--
-- Name: audit_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_logs (
    id integer NOT NULL,
    user_id integer,
    action character varying(120) NOT NULL,
    object_type character varying(80),
    object_id character varying(160),
    details jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    organization_id integer DEFAULT 1 NOT NULL
);


--
-- Name: audit_logs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.audit_logs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: audit_logs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.audit_logs_id_seq OWNED BY public.audit_logs.id;


--
-- Name: build_order_contacts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.build_order_contacts (
    id integer NOT NULL,
    organization_id integer NOT NULL,
    ciphertext character varying(4000) NOT NULL,
    expires_at integer NOT NULL
);


--
-- Name: build_order_contacts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.build_order_contacts_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: build_order_contacts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.build_order_contacts_id_seq OWNED BY public.build_order_contacts.id;


--
-- Name: build_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.build_orders (
    id integer NOT NULL,
    organization_id integer NOT NULL,
    idempotency_key character varying(64) NOT NULL,
    payload_hash character varying(64) NOT NULL,
    contact_id integer,
    snapshot jsonb NOT NULL,
    payment_method character varying(80) NOT NULL,
    status character varying(20) DEFAULT 'new'::character varying NOT NULL,
    assigned_user_id integer,
    consent_version character varying(40) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    quote_hash character varying(64),
    quote_ref character varying(32),
    website_order_number character varying(64)
);


--
-- Name: build_orders_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.build_orders_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: build_orders_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.build_orders_id_seq OWNED BY public.build_orders.id;


--
-- Name: catalog_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.catalog_sources (
    id integer NOT NULL,
    code character varying(40) NOT NULL,
    name character varying(160) NOT NULL,
    endpoint character varying(500) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    organization_id integer DEFAULT 1 NOT NULL,
    is_active boolean DEFAULT true NOT NULL
);


--
-- Name: catalog_sources_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.catalog_sources_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: catalog_sources_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.catalog_sources_id_seq OWNED BY public.catalog_sources.id;


--
-- Name: categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.categories (
    id integer NOT NULL,
    source_id integer NOT NULL,
    source_category_id character varying(300) NOT NULL,
    parent_id integer,
    name character varying(500) NOT NULL,
    selection_category boolean DEFAULT false NOT NULL,
    property_template_code character varying(80),
    organization_id integer DEFAULT 1 NOT NULL,
    required_for_build boolean DEFAULT false NOT NULL
);


--
-- Name: categories_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.categories_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: categories_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.categories_id_seq OWNED BY public.categories.id;


--
-- Name: category_attributes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.category_attributes (
    category_id integer NOT NULL,
    attribute_id integer NOT NULL,
    required_for_selection boolean DEFAULT false NOT NULL,
    ai_blocked boolean DEFAULT false NOT NULL,
    organization_id integer DEFAULT 1 NOT NULL
);


--
-- Name: category_structure_checks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.category_structure_checks (
    category_id integer NOT NULL,
    fingerprint character varying(64) NOT NULL,
    report jsonb NOT NULL,
    checked_at timestamp with time zone DEFAULT now() NOT NULL,
    organization_id integer DEFAULT 1 NOT NULL
);


--
-- Name: customer_build_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.customer_build_jobs (
    id bigint NOT NULL,
    organization_id integer NOT NULL,
    session_id character varying(48) NOT NULL,
    request_id character varying(48) NOT NULL,
    fingerprint character varying(64) NOT NULL,
    state character varying(12) NOT NULL,
    phase character varying(48) NOT NULL,
    request_data jsonb NOT NULL,
    result jsonb,
    recipient jsonb,
    created_at bigint NOT NULL,
    next_attempt bigint NOT NULL,
    deadline bigint NOT NULL,
    lease_until bigint,
    lease character varying(48),
    attempts integer NOT NULL,
    finished_at bigint,
    elapsed_ms integer
);


--
-- Name: customer_build_jobs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.customer_build_jobs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: customer_build_jobs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.customer_build_jobs_id_seq OWNED BY public.customer_build_jobs.id;


--
-- Name: import_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.import_logs (
    id integer NOT NULL,
    source_id integer NOT NULL,
    status character varying(40) NOT NULL,
    records_expected integer NOT NULL,
    records_imported integer NOT NULL,
    source_downloaded_at timestamp with time zone,
    snapshot_sha256 character varying(64) NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    error_summary character varying(1000),
    organization_id integer DEFAULT 1 NOT NULL
);


--
-- Name: import_logs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.import_logs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: import_logs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.import_logs_id_seq OWNED BY public.import_logs.id;


--
-- Name: job_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.job_items (
    id integer NOT NULL,
    job_id integer NOT NULL,
    product_id integer,
    status character varying(40) NOT NULL,
    details jsonb,
    organization_id integer DEFAULT 1 NOT NULL
);


--
-- Name: job_items_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.job_items_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: job_items_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.job_items_id_seq OWNED BY public.job_items.id;


--
-- Name: jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.jobs (
    id integer NOT NULL,
    job_type character varying(80) NOT NULL,
    status character varying(40) NOT NULL,
    total integer NOT NULL,
    completed integer NOT NULL,
    skipped integer NOT NULL,
    failed integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    organization_id integer DEFAULT 1 NOT NULL
);


--
-- Name: jobs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.jobs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: jobs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.jobs_id_seq OWNED BY public.jobs.id;


--
-- Name: mini_app_integrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mini_app_integrations (
    organization_id integer NOT NULL,
    bot_username character varying(32),
    bot_token_ciphertext text,
    public_url character varying(1024)
);


--
-- Name: organizations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.organizations (
    id integer NOT NULL,
    name character varying(200) NOT NULL,
    primary_color character varying(7) DEFAULT '#ff416c'::character varying NOT NULL,
    logo_data bytea,
    logo_content_type character varying(32),
    short_name character varying(100),
    mini_app_enabled boolean DEFAULT false NOT NULL,
    ai_enabled boolean DEFAULT true NOT NULL,
    operations jsonb,
    onboarding_required boolean DEFAULT false NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    welcome_headline jsonb,
    product_links jsonb
);


--
-- Name: organizations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.organizations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: organizations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.organizations_id_seq OWNED BY public.organizations.id;


--
-- Name: p1_sync_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.p1_sync_settings (
    organization_id integer NOT NULL,
    encrypted_token text,
    enabled boolean DEFAULT false NOT NULL,
    interval_minutes integer DEFAULT 30 NOT NULL,
    next_run_at timestamp with time zone,
    requested_at timestamp with time zone,
    last_started_at timestamp with time zone,
    last_finished_at timestamp with time zone,
    status character varying(12) DEFAULT 'idle'::character varying NOT NULL,
    last_error character varying(300),
    CONSTRAINT ck_p1_sync_interval CHECK (((interval_minutes >= 1) AND (interval_minutes <= 1440))),
    CONSTRAINT ck_p1_sync_status CHECK (((status)::text = ANY ((ARRAY['idle'::character varying, 'running'::character varying, 'completed'::character varying, 'failed'::character varying])::text[])))
);


--
-- Name: product_attributes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_attributes (
    id integer NOT NULL,
    product_id integer NOT NULL,
    attribute_id integer NOT NULL,
    value_string character varying,
    value_number numeric(20,2),
    value_boolean boolean,
    value_json jsonb,
    source_url character varying(2000),
    source_kind character varying(40),
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    value_state character varying(24) DEFAULT 'known'::character varying NOT NULL,
    organization_id integer DEFAULT 1 NOT NULL
);


--
-- Name: product_attributes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.product_attributes_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: product_attributes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.product_attributes_id_seq OWNED BY public.product_attributes.id;


--
-- Name: product_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_categories (
    product_id integer NOT NULL,
    category_id integer NOT NULL
);


--
-- Name: product_source_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_source_links (
    id integer NOT NULL,
    product_id integer NOT NULL,
    offer_id integer NOT NULL,
    organization_id integer DEFAULT 1 NOT NULL
);


--
-- Name: product_source_links_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.product_source_links_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: product_source_links_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.product_source_links_id_seq OWNED BY public.product_source_links.id;


--
-- Name: products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.products (
    id integer NOT NULL,
    source_id integer NOT NULL,
    sku character varying(120) NOT NULL,
    name character varying(1000) NOT NULL,
    manufacturer_article character varying(300),
    manufacturer character varying(300),
    price numeric(18,2),
    price_bonus numeric(18,2),
    price_special numeric(18,2),
    currency character varying(3) DEFAULT 'KZT'::character varying NOT NULL,
    status character varying(40) DEFAULT 'active'::character varying NOT NULL,
    is_archived boolean,
    validity_check boolean,
    selection_enabled boolean DEFAULT true NOT NULL,
    image_url character varying(2000),
    image_path character varying(1000),
    raw_data jsonb NOT NULL,
    imported_at timestamp with time zone DEFAULT now() NOT NULL,
    organization_id integer DEFAULT 1 NOT NULL
);


--
-- Name: products_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.products_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: products_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.products_id_seq OWNED BY public.products.id;


--
-- Name: property_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.property_rules (
    id integer NOT NULL,
    scope character varying(40) NOT NULL,
    category_id integer,
    attribute_id integer,
    code character varying(160) NOT NULL,
    source character varying(20) NOT NULL,
    definition jsonb NOT NULL,
    active boolean DEFAULT true NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    organization_id integer DEFAULT 1 NOT NULL
);


--
-- Name: property_rules_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.property_rules_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: property_rules_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.property_rules_id_seq OWNED BY public.property_rules.id;


--
-- Name: property_values; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.property_values (
    id integer NOT NULL,
    attribute_id integer NOT NULL,
    value_key character varying NOT NULL,
    value_json jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    organization_id integer DEFAULT 1 NOT NULL
);


--
-- Name: property_values_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.property_values_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: property_values_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.property_values_id_seq OWNED BY public.property_values.id;


--
-- Name: supplier_offers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.supplier_offers (
    id integer NOT NULL,
    source_id integer NOT NULL,
    sku character varying(120) NOT NULL,
    raw_data jsonb NOT NULL,
    price numeric(18,2),
    price_bonus numeric(18,2),
    price_special numeric(18,2),
    currency character varying(3) DEFAULT 'KZT'::character varying NOT NULL,
    is_archived boolean,
    imported_at timestamp with time zone DEFAULT now() NOT NULL,
    is_current boolean DEFAULT true NOT NULL,
    organization_id integer DEFAULT 1 NOT NULL
);


--
-- Name: supplier_offers_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.supplier_offers_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: supplier_offers_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.supplier_offers_id_seq OWNED BY public.supplier_offers.id;


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id integer NOT NULL,
    username character varying(80) NOT NULL,
    password_hash character varying(255) NOT NULL,
    role character varying(32) DEFAULT 'manager'::character varying NOT NULL,
    must_change_password boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    organization_id integer DEFAULT 1 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    mfa_secret_ciphertext text,
    mfa_last_step bigint,
    mfa_recovery_hashes jsonb
);


--
-- Name: users_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.users_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: users_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.users_id_seq OWNED BY public.users.id;


--
-- Name: validation_reasons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.validation_reasons (
    id integer NOT NULL,
    product_id integer NOT NULL,
    code character varying(120) NOT NULL,
    message character varying(1000) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    organization_id integer DEFAULT 1 NOT NULL
);


--
-- Name: validation_reasons_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.validation_reasons_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: validation_reasons_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.validation_reasons_id_seq OWNED BY public.validation_reasons.id;


--
-- Name: ai_request_queue id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_request_queue ALTER COLUMN id SET DEFAULT nextval('public.ai_request_queue_id_seq'::regclass);


--
-- Name: attributes id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.attributes ALTER COLUMN id SET DEFAULT nextval('public.attributes_id_seq'::regclass);


--
-- Name: audit_logs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs ALTER COLUMN id SET DEFAULT nextval('public.audit_logs_id_seq'::regclass);


--
-- Name: build_order_contacts id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.build_order_contacts ALTER COLUMN id SET DEFAULT nextval('public.build_order_contacts_id_seq'::regclass);


--
-- Name: build_orders id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.build_orders ALTER COLUMN id SET DEFAULT nextval('public.build_orders_id_seq'::regclass);


--
-- Name: catalog_sources id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_sources ALTER COLUMN id SET DEFAULT nextval('public.catalog_sources_id_seq'::regclass);


--
-- Name: categories id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories ALTER COLUMN id SET DEFAULT nextval('public.categories_id_seq'::regclass);


--
-- Name: customer_build_jobs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_build_jobs ALTER COLUMN id SET DEFAULT nextval('public.customer_build_jobs_id_seq'::regclass);


--
-- Name: import_logs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_logs ALTER COLUMN id SET DEFAULT nextval('public.import_logs_id_seq'::regclass);


--
-- Name: job_items id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_items ALTER COLUMN id SET DEFAULT nextval('public.job_items_id_seq'::regclass);


--
-- Name: jobs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jobs ALTER COLUMN id SET DEFAULT nextval('public.jobs_id_seq'::regclass);


--
-- Name: organizations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organizations ALTER COLUMN id SET DEFAULT nextval('public.organizations_id_seq'::regclass);


--
-- Name: product_attributes id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_attributes ALTER COLUMN id SET DEFAULT nextval('public.product_attributes_id_seq'::regclass);


--
-- Name: product_source_links id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_source_links ALTER COLUMN id SET DEFAULT nextval('public.product_source_links_id_seq'::regclass);


--
-- Name: products id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products ALTER COLUMN id SET DEFAULT nextval('public.products_id_seq'::regclass);


--
-- Name: property_rules id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.property_rules ALTER COLUMN id SET DEFAULT nextval('public.property_rules_id_seq'::regclass);


--
-- Name: property_values id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.property_values ALTER COLUMN id SET DEFAULT nextval('public.property_values_id_seq'::regclass);


--
-- Name: supplier_offers id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.supplier_offers ALTER COLUMN id SET DEFAULT nextval('public.supplier_offers_id_seq'::regclass);


--
-- Name: users id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);


--
-- Name: validation_reasons id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.validation_reasons ALTER COLUMN id SET DEFAULT nextval('public.validation_reasons_id_seq'::regclass);


--
-- Name: admin_sessions admin_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_sessions
    ADD CONSTRAINT admin_sessions_pkey PRIMARY KEY (token_hash);


--
-- Name: ai_explanation_receipts ai_explanation_receipts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_explanation_receipts
    ADD CONSTRAINT ai_explanation_receipts_pkey PRIMARY KEY (organization_id, request_id);


--
-- Name: ai_provider_settings ai_provider_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_provider_settings
    ADD CONSTRAINT ai_provider_settings_pkey PRIMARY KEY (organization_id, provider);


--
-- Name: ai_request_leases ai_request_leases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_request_leases
    ADD CONSTRAINT ai_request_leases_pkey PRIMARY KEY (id);


--
-- Name: ai_request_queue ai_request_queue_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_request_queue
    ADD CONSTRAINT ai_request_queue_pkey PRIMARY KEY (id);


--
-- Name: ai_usage_budgets ai_usage_budgets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_usage_budgets
    ADD CONSTRAINT ai_usage_budgets_pkey PRIMARY KEY (organization_id);


--
-- Name: alembic_version alembic_version_pkc; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alembic_version
    ADD CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num);


--
-- Name: attributes attributes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.attributes
    ADD CONSTRAINT attributes_pkey PRIMARY KEY (id);


--
-- Name: audit_logs audit_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_pkey PRIMARY KEY (id);


--
-- Name: build_order_contacts build_order_contacts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.build_order_contacts
    ADD CONSTRAINT build_order_contacts_pkey PRIMARY KEY (id);


--
-- Name: build_orders build_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.build_orders
    ADD CONSTRAINT build_orders_pkey PRIMARY KEY (id);


--
-- Name: catalog_sources catalog_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_sources
    ADD CONSTRAINT catalog_sources_pkey PRIMARY KEY (id);


--
-- Name: categories categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_pkey PRIMARY KEY (id);


--
-- Name: category_attributes category_attributes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category_attributes
    ADD CONSTRAINT category_attributes_pkey PRIMARY KEY (category_id, attribute_id);


--
-- Name: category_structure_checks category_structure_checks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category_structure_checks
    ADD CONSTRAINT category_structure_checks_pkey PRIMARY KEY (category_id);


--
-- Name: customer_build_jobs customer_build_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_build_jobs
    ADD CONSTRAINT customer_build_jobs_pkey PRIMARY KEY (id);


--
-- Name: import_logs import_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_logs
    ADD CONSTRAINT import_logs_pkey PRIMARY KEY (id);


--
-- Name: job_items job_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_items
    ADD CONSTRAINT job_items_pkey PRIMARY KEY (id);


--
-- Name: jobs jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jobs
    ADD CONSTRAINT jobs_pkey PRIMARY KEY (id);


--
-- Name: mini_app_integrations mini_app_integrations_bot_username_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mini_app_integrations
    ADD CONSTRAINT mini_app_integrations_bot_username_key UNIQUE (bot_username);


--
-- Name: mini_app_integrations mini_app_integrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mini_app_integrations
    ADD CONSTRAINT mini_app_integrations_pkey PRIMARY KEY (organization_id);


--
-- Name: organizations organizations_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_name_key UNIQUE (name);


--
-- Name: organizations organizations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_pkey PRIMARY KEY (id);


--
-- Name: p1_sync_settings p1_sync_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.p1_sync_settings
    ADD CONSTRAINT p1_sync_settings_pkey PRIMARY KEY (organization_id);


--
-- Name: product_attributes product_attributes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_attributes
    ADD CONSTRAINT product_attributes_pkey PRIMARY KEY (id);


--
-- Name: product_categories product_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_categories
    ADD CONSTRAINT product_categories_pkey PRIMARY KEY (product_id, category_id);


--
-- Name: product_source_links product_source_links_offer_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_source_links
    ADD CONSTRAINT product_source_links_offer_id_key UNIQUE (offer_id);


--
-- Name: product_source_links product_source_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_source_links
    ADD CONSTRAINT product_source_links_pkey PRIMARY KEY (id);


--
-- Name: products products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_pkey PRIMARY KEY (id);


--
-- Name: property_rules property_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.property_rules
    ADD CONSTRAINT property_rules_pkey PRIMARY KEY (id);


--
-- Name: property_values property_values_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.property_values
    ADD CONSTRAINT property_values_pkey PRIMARY KEY (id);


--
-- Name: supplier_offers supplier_offers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.supplier_offers
    ADD CONSTRAINT supplier_offers_pkey PRIMARY KEY (id);


--
-- Name: attributes uq_attribute_organization_code; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.attributes
    ADD CONSTRAINT uq_attribute_organization_code UNIQUE (organization_id, code);


--
-- Name: build_orders uq_build_orders_quote_ref; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.build_orders
    ADD CONSTRAINT uq_build_orders_quote_ref UNIQUE (quote_ref);


--
-- Name: build_orders uq_build_orders_receipt; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.build_orders
    ADD CONSTRAINT uq_build_orders_receipt UNIQUE (organization_id, idempotency_key);


--
-- Name: build_orders uq_build_orders_website_number; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.build_orders
    ADD CONSTRAINT uq_build_orders_website_number UNIQUE (website_order_number);


--
-- Name: categories uq_category_source_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT uq_category_source_key UNIQUE (source_id, source_category_id);


--
-- Name: customer_build_jobs uq_customer_build_request; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_build_jobs
    ADD CONSTRAINT uq_customer_build_request UNIQUE (organization_id, session_id, request_id);


--
-- Name: supplier_offers uq_offer_source_sku; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.supplier_offers
    ADD CONSTRAINT uq_offer_source_sku UNIQUE (source_id, sku);


--
-- Name: product_attributes uq_product_attribute; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_attributes
    ADD CONSTRAINT uq_product_attribute UNIQUE (product_id, attribute_id);


--
-- Name: product_source_links uq_product_offer_link; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_source_links
    ADD CONSTRAINT uq_product_offer_link UNIQUE (product_id, offer_id);


--
-- Name: product_categories uq_product_single_category; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_categories
    ADD CONSTRAINT uq_product_single_category UNIQUE (product_id);


--
-- Name: products uq_product_source_sku; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT uq_product_source_sku UNIQUE (source_id, sku);


--
-- Name: property_rules uq_property_rule_scope; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.property_rules
    ADD CONSTRAINT uq_property_rule_scope UNIQUE (organization_id, scope, source, code);


--
-- Name: property_values uq_property_value_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.property_values
    ADD CONSTRAINT uq_property_value_key UNIQUE (attribute_id, value_key);


--
-- Name: catalog_sources uq_source_organization_code; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_sources
    ADD CONSTRAINT uq_source_organization_code UNIQUE (organization_id, code);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: validation_reasons validation_reasons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.validation_reasons
    ADD CONSTRAINT validation_reasons_pkey PRIMARY KEY (id);


--
-- Name: ix_admin_sessions_expires_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_admin_sessions_expires_at ON public.admin_sessions USING btree (expires_at);


--
-- Name: ix_admin_sessions_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_admin_sessions_user_id ON public.admin_sessions USING btree (user_id);


--
-- Name: ix_ai_request_leases_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_ai_request_leases_organization_id ON public.ai_request_leases USING btree (organization_id);


--
-- Name: ix_ai_request_queue_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_ai_request_queue_organization_id ON public.ai_request_queue USING btree (organization_id);


--
-- Name: ix_attributes_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_attributes_organization_id ON public.attributes USING btree (organization_id);


--
-- Name: ix_audit_logs_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audit_logs_organization_id ON public.audit_logs USING btree (organization_id);


--
-- Name: ix_build_order_contacts_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_build_order_contacts_organization_id ON public.build_order_contacts USING btree (organization_id);


--
-- Name: ix_build_orders_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_build_orders_organization_id ON public.build_orders USING btree (organization_id);


--
-- Name: ix_catalog_sources_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_catalog_sources_organization_id ON public.catalog_sources USING btree (organization_id);


--
-- Name: ix_categories_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_categories_organization_id ON public.categories USING btree (organization_id);


--
-- Name: ix_category_attributes_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_category_attributes_organization_id ON public.category_attributes USING btree (organization_id);


--
-- Name: ix_category_structure_checks_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_category_structure_checks_organization_id ON public.category_structure_checks USING btree (organization_id);


--
-- Name: ix_customer_build_jobs_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_customer_build_jobs_organization_id ON public.customer_build_jobs USING btree (organization_id);


--
-- Name: ix_customer_build_jobs_state; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_customer_build_jobs_state ON public.customer_build_jobs USING btree (state);


--
-- Name: ix_import_logs_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_import_logs_organization_id ON public.import_logs USING btree (organization_id);


--
-- Name: ix_job_items_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_job_items_organization_id ON public.job_items USING btree (organization_id);


--
-- Name: ix_jobs_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_jobs_organization_id ON public.jobs USING btree (organization_id);


--
-- Name: ix_product_attributes_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_product_attributes_organization_id ON public.product_attributes USING btree (organization_id);


--
-- Name: ix_product_source_links_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_product_source_links_organization_id ON public.product_source_links USING btree (organization_id);


--
-- Name: ix_products_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_products_organization_id ON public.products USING btree (organization_id);


--
-- Name: ix_products_sku; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_products_sku ON public.products USING btree (sku);


--
-- Name: ix_property_rules_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_property_rules_organization_id ON public.property_rules USING btree (organization_id);


--
-- Name: ix_property_values_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_property_values_organization_id ON public.property_values USING btree (organization_id);


--
-- Name: ix_supplier_offers_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_supplier_offers_organization_id ON public.supplier_offers USING btree (organization_id);


--
-- Name: ix_supplier_offers_sku; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_supplier_offers_sku ON public.supplier_offers USING btree (sku);


--
-- Name: ix_supplier_offers_source_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_supplier_offers_source_id ON public.supplier_offers USING btree (source_id);


--
-- Name: ix_users_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_users_organization_id ON public.users USING btree (organization_id);


--
-- Name: ix_users_username; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ix_users_username ON public.users USING btree (username);


--
-- Name: ix_validation_reasons_organization_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_validation_reasons_organization_id ON public.validation_reasons USING btree (organization_id);


--
-- Name: admin_sessions admin_sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_sessions
    ADD CONSTRAINT admin_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: ai_explanation_receipts ai_explanation_receipts_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_explanation_receipts
    ADD CONSTRAINT ai_explanation_receipts_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: ai_request_leases ai_request_leases_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_request_leases
    ADD CONSTRAINT ai_request_leases_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: ai_request_queue ai_request_queue_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_request_queue
    ADD CONSTRAINT ai_request_queue_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: ai_usage_budgets ai_usage_budgets_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_usage_budgets
    ADD CONSTRAINT ai_usage_budgets_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: audit_logs audit_logs_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: build_order_contacts build_order_contacts_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.build_order_contacts
    ADD CONSTRAINT build_order_contacts_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: build_orders build_orders_assigned_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.build_orders
    ADD CONSTRAINT build_orders_assigned_user_id_fkey FOREIGN KEY (assigned_user_id) REFERENCES public.users(id);


--
-- Name: build_orders build_orders_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.build_orders
    ADD CONSTRAINT build_orders_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.build_order_contacts(id);


--
-- Name: build_orders build_orders_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.build_orders
    ADD CONSTRAINT build_orders_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: categories categories_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.categories(id) ON DELETE SET NULL;


--
-- Name: categories categories_source_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_source_id_fkey FOREIGN KEY (source_id) REFERENCES public.catalog_sources(id) ON DELETE RESTRICT;


--
-- Name: category_attributes category_attributes_attribute_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category_attributes
    ADD CONSTRAINT category_attributes_attribute_id_fkey FOREIGN KEY (attribute_id) REFERENCES public.attributes(id) ON DELETE CASCADE;


--
-- Name: category_attributes category_attributes_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category_attributes
    ADD CONSTRAINT category_attributes_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.categories(id) ON DELETE CASCADE;


--
-- Name: category_structure_checks category_structure_checks_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category_structure_checks
    ADD CONSTRAINT category_structure_checks_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.categories(id) ON DELETE CASCADE;


--
-- Name: customer_build_jobs customer_build_jobs_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_build_jobs
    ADD CONSTRAINT customer_build_jobs_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: ai_provider_settings fk_ai_provider_settings_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_provider_settings
    ADD CONSTRAINT fk_ai_provider_settings_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: attributes fk_attributes_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.attributes
    ADD CONSTRAINT fk_attributes_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: audit_logs fk_audit_logs_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT fk_audit_logs_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: catalog_sources fk_catalog_sources_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_sources
    ADD CONSTRAINT fk_catalog_sources_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: categories fk_categories_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT fk_categories_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: category_attributes fk_category_attributes_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category_attributes
    ADD CONSTRAINT fk_category_attributes_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: category_structure_checks fk_category_structure_checks_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.category_structure_checks
    ADD CONSTRAINT fk_category_structure_checks_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: import_logs fk_import_logs_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_logs
    ADD CONSTRAINT fk_import_logs_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: job_items fk_job_items_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_items
    ADD CONSTRAINT fk_job_items_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: jobs fk_jobs_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jobs
    ADD CONSTRAINT fk_jobs_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: product_attributes fk_product_attributes_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_attributes
    ADD CONSTRAINT fk_product_attributes_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: product_source_links fk_product_source_links_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_source_links
    ADD CONSTRAINT fk_product_source_links_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: products fk_products_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT fk_products_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: property_rules fk_property_rules_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.property_rules
    ADD CONSTRAINT fk_property_rules_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: property_values fk_property_values_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.property_values
    ADD CONSTRAINT fk_property_values_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: supplier_offers fk_supplier_offers_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.supplier_offers
    ADD CONSTRAINT fk_supplier_offers_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: users fk_users_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT fk_users_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: validation_reasons fk_validation_reasons_organization; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.validation_reasons
    ADD CONSTRAINT fk_validation_reasons_organization FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: import_logs import_logs_source_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_logs
    ADD CONSTRAINT import_logs_source_id_fkey FOREIGN KEY (source_id) REFERENCES public.catalog_sources(id) ON DELETE RESTRICT;


--
-- Name: job_items job_items_job_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_items
    ADD CONSTRAINT job_items_job_id_fkey FOREIGN KEY (job_id) REFERENCES public.jobs(id) ON DELETE CASCADE;


--
-- Name: job_items job_items_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_items
    ADD CONSTRAINT job_items_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE SET NULL;


--
-- Name: mini_app_integrations mini_app_integrations_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mini_app_integrations
    ADD CONSTRAINT mini_app_integrations_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: p1_sync_settings p1_sync_settings_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.p1_sync_settings
    ADD CONSTRAINT p1_sync_settings_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: product_attributes product_attributes_attribute_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_attributes
    ADD CONSTRAINT product_attributes_attribute_id_fkey FOREIGN KEY (attribute_id) REFERENCES public.attributes(id) ON DELETE RESTRICT;


--
-- Name: product_attributes product_attributes_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_attributes
    ADD CONSTRAINT product_attributes_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;


--
-- Name: product_categories product_categories_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_categories
    ADD CONSTRAINT product_categories_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.categories(id) ON DELETE CASCADE;


--
-- Name: product_categories product_categories_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_categories
    ADD CONSTRAINT product_categories_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;


--
-- Name: product_source_links product_source_links_offer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_source_links
    ADD CONSTRAINT product_source_links_offer_id_fkey FOREIGN KEY (offer_id) REFERENCES public.supplier_offers(id) ON DELETE CASCADE;


--
-- Name: product_source_links product_source_links_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_source_links
    ADD CONSTRAINT product_source_links_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;


--
-- Name: products products_source_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_source_id_fkey FOREIGN KEY (source_id) REFERENCES public.catalog_sources(id) ON DELETE RESTRICT;


--
-- Name: property_rules property_rules_attribute_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.property_rules
    ADD CONSTRAINT property_rules_attribute_id_fkey FOREIGN KEY (attribute_id) REFERENCES public.attributes(id) ON DELETE RESTRICT;


--
-- Name: property_rules property_rules_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.property_rules
    ADD CONSTRAINT property_rules_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.categories(id) ON DELETE RESTRICT;


--
-- Name: property_values property_values_attribute_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.property_values
    ADD CONSTRAINT property_values_attribute_id_fkey FOREIGN KEY (attribute_id) REFERENCES public.attributes(id) ON DELETE CASCADE;


--
-- Name: supplier_offers supplier_offers_source_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.supplier_offers
    ADD CONSTRAINT supplier_offers_source_id_fkey FOREIGN KEY (source_id) REFERENCES public.catalog_sources(id) ON DELETE RESTRICT;


--
-- Name: validation_reasons validation_reasons_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.validation_reasons
    ADD CONSTRAINT validation_reasons_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--

\unrestrict wALpcexYPhMms8cfhPCdoBFJnT1FXj8zfOqurxShnHu8zyBn9KYu7IuAu8VjVCc

