/**
 * 演示环境的固定口令与验证码（虚构数据）。
 * 单独成文件、零依赖：登录相关页面只需要这两个常量，不能因此把整套 Mock 打进主包。
 */
export const DEMO_PASSWORD = 'demo-only';
/** 演示验证码：所有短信验证码都用它。 */
export const DEMO_SMS_CODE = '123456';
