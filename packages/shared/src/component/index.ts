// 纯组件放这里：只依赖 props 和 @hdm/ui，不含业务语义。
// 判断标准：换一个项目还能原样使用，不需要改名字或改逻辑。
// 带业务语义的复用组件（依赖 API 类型、store、业务规则）放 apps/web/src/components；
// 只服务单个页面的放该页面同级 _components/。
export {}
