-- 迭代 31：画板（boards）取代「智能合集」。
-- 旧表只存 filter_json、随规则实时求值，与文件夹/标签职责重合，代码入口已全部删除；
-- 语义没有继承价值（规则就是一次搜索条件），所以直接丢弃而不是迁移数据。
DROP TABLE IF EXISTS smart_collections;
